package com.neontag.nativemodules.vision

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.Size
import android.view.Display
import android.view.Surface
import androidx.annotation.OptIn
import androidx.camera.camera2.interop.ExperimentalCamera2Interop
import androidx.camera.camera2.interop.cameraCharacteristics
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import androidx.lifecycle.ProcessLifecycleOwner
import java.util.concurrent.Executors

/** Takes a camera picture on the camera thread; the picture is closed after the call. */
fun interface FrameConsumer {
  /** [camera] counts camera starts; [realtimeClock]: clock of the timestamp, see [PoseMath.captureTimeMs]. */
  fun onFrame(image: ImageProxy, camera: Int, realtimeClock: Boolean)
}

/**
 * The CameraX session: preview and analysis stream with the same field of view. Bound to the process, not to an activity:
 * CameraX closes the camera in the background and opens it again afterwards. Everything runs on the main thread, except
 * the pictures.
 */
class CameraSession(
    private val context: Context,
    emit: (state: String, error: VisionException?) -> Unit,
    private val consumer: FrameConsumer,
) {
  /** One opened camera: its objects live until [unbind]. */
  private class Bound(val number: Int, val preview: Preview, val analysis: ImageAnalysis) {
    var state: LiveData<CameraState>? = null
    var open = false
    var trouble: VisionException? = null
    /** Written by the camera thread. */
    @Volatile var frames = 0L
    /** The next picture has to be reported to [CameraStatus]. */
    @Volatile var announce = true
  }

  private val main = Handler(Looper.getMainLooper())
  private val cameraThread = Executors.newSingleThreadExecutor { Thread(it, "NeonTagCamera") }
  private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
  private val status = CameraStatus(emit)
  private val previews = ArrayList<CameraPreviewView>()

  private var provider: ProcessCameraProvider? = null
  private var facing = FACING_BACK
  /** Counts start() and stop(): late answers to older requests are ignored. */
  private var request = 0
  private var cameras = 0
  private var bound: Bound? = null
  private var foreground = false
  private var observingProcess = false
  /** The camera failed while the app was in the background: open it again when the app is back. */
  private var rebindOnReturn = false

  // ---- start and stop ----

  /** CameraX prepares itself in the background, which takes long on a slow phone: the first [start] then finds it ready. */
  fun prepare() {
    if (provider == null) ProcessCameraProvider.getInstance(context)
  }

  fun start(facing: String, done: (Result<CameraInfo>) -> Unit) {
    unbind()
    observeProcess()
    val current = ++request
    rebindOnReturn = false
    this.facing = if (facing == FACING_FRONT) FACING_FRONT else FACING_BACK
    status.start(done)
    main.removeCallbacks(ticker)
    main.postDelayed(ticker, TICK_MS)
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
      return fail(VisionException("denied", "The app may not use the camera."))
    }
    val future = ProcessCameraProvider.getInstance(context)
    future.addListener(
        {
          if (current == request) {
            try {
              provider = future.get()
              bind()
            } catch (e: Exception) {
              fail(VisionException("unknown", "Could not reach the camera (${(e.cause ?: e).message}).", e))
            }
          }
        },
        ContextCompat.getMainExecutor(context))
  }

  fun stop() {
    request++
    main.removeCallbacks(ticker)
    unbind()
    status.stop()
  }

  /** Reports the failure and leaves the camera closed; starting again is up to the app. */
  private fun fail(error: VisionException) {
    request++
    main.removeCallbacks(ticker)
    unbind()
    status.fail(error)
  }

  private fun bind() {
    val provider = provider ?: return
    unbind()
    val selector = if (facing == FACING_FRONT) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
    if (!provider.hasCamera(selector)) return fail(VisionException("not_found", "This device has no such camera ($facing)."))

    // The same request for both streams, so that they show the same part of the scene.
    val resolution =
        ResolutionSelector.Builder()
            .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
            .setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
            .build()
    val rotation = displayRotation()
    val preview = Preview.Builder().setResolutionSelector(resolution).setTargetRotation(rotation).build()
    val analysis =
        ImageAnalysis.Builder()
            .setResolutionSelector(resolution)
            .setTargetRotation(rotation)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .build()
    val next = Bound(++cameras, preview, analysis)
    bound = next
    preview.surfaceProvider = previews.lastOrNull()?.surfaceProvider
    try {
      val camera = provider.bindToLifecycle(ProcessLifecycleOwner.get(), selector, preview, analysis)
      val realtime = usesRealtimeClock(camera.cameraInfo)
      analysis.setAnalyzer(cameraThread) { image -> image.use { onPicture(next, it, realtime) } }
      next.state = camera.cameraInfo.cameraState.also { it.observeForever(stateObserver) }
      displays.registerDisplayListener(displayListener, main)
      warnIfDifferentView(preview, analysis)
    } catch (e: Exception) {
      // IllegalArgumentException: no combination of streams that this camera can deliver.
      val code = if (e is IllegalArgumentException) "unsupported" else "unknown"
      fail(VisionException(code, "Could not open the camera (${e.message}).", e))
    }
  }

  private fun unbind() {
    val old = bound ?: return
    bound = null
    displays.unregisterDisplayListener(displayListener)
    old.state?.removeObserver(stateObserver)
    old.analysis.clearAnalyzer()
    old.preview.surfaceProvider = null
    provider?.unbind(old.preview, old.analysis)
  }

  private fun warnIfDifferentView(preview: Preview, analysis: ImageAnalysis) {
    val a = preview.resolutionInfo?.resolution ?: return
    val b = analysis.resolutionInfo?.resolution ?: return
    val ratio = a.width.toDouble() * b.height / (a.height.toDouble() * b.width)
    if (ratio < 0.98 || ratio > 1.02) Log.w(TAG, "preview $a and analysis $b show different parts of the scene")
  }

  @OptIn(ExperimentalCamera2Interop::class)
  private fun usesRealtimeClock(info: androidx.camera.core.CameraInfo): Boolean =
      runCatching { info.cameraCharacteristics.get(CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE) }.getOrNull() ==
          CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE_REALTIME

  // ---- pictures (camera thread) ----

  private fun onPicture(from: Bound, image: ImageProxy, realtime: Boolean) {
    from.frames++
    if (from.announce) {
      from.announce = false
      val turned = image.imageInfo.rotationDegrees % 180 != 0
      val width = if (turned) image.height else image.width
      val height = if (turned) image.width else image.height
      main.post { onAnnounced(from, width, height) }
    }
    consumer.onFrame(image, from.number, realtime)
  }

  private fun onAnnounced(from: Bound, width: Int, height: Int) {
    if (from !== bound) return
    // A last picture of a camera that is being closed does not count: wait for the next one.
    if (foreground && from.open) status.frames(CameraInfo(facing, width, height)) else from.announce = true
  }

  // ---- interruptions ----

  private val stateObserver = Observer<CameraState> { onCameraState(it) }

  private fun onCameraState(state: CameraState) {
    val current = bound ?: return
    current.open = state.type == CameraState.Type.OPEN
    val error = state.error
    current.trouble = error?.let { failure(it) }
    if (error?.type == CameraState.ErrorType.CRITICAL) {
      if (foreground) return fail(failure(error))
      // Android refuses the camera to apps in the background; that says nothing about later.
      rebindOnReturn = true
    }
    if (!current.open) interrupted(current)
  }

  private fun interrupted(current: Bound) {
    status.lost()
    current.announce = true
  }

  private fun failure(error: CameraState.StateError): VisionException {
    val (code, message) =
        when (error.code) {
          CameraState.ERROR_CAMERA_IN_USE,
          CameraState.ERROR_MAX_CAMERAS_IN_USE -> "in_use" to "Another app is using the camera."
          CameraState.ERROR_DO_NOT_DISTURB_MODE_ENABLED -> "in_use" to "\"Do not disturb\" blocks the camera on this phone."
          CameraState.ERROR_CAMERA_DISABLED -> "denied" to "The camera is switched off on this phone."
          CameraState.ERROR_STREAM_CONFIG -> "unsupported" to "This camera cannot deliver the pictures the game needs."
          CameraState.ERROR_CAMERA_REMOVED -> "not_found" to "The camera was disconnected."
          else -> "unknown" to "The camera failed (code ${error.code})."
        }
    return VisionException(code, message, error.cause)
  }

  private fun observeProcess() {
    if (observingProcess) return
    observingProcess = true
    val process = ProcessLifecycleOwner.get().lifecycle
    foreground = process.currentState.isAtLeast(Lifecycle.State.STARTED)
    process.addObserver(
        object : DefaultLifecycleObserver {
          override fun onStart(owner: LifecycleOwner) {
            foreground = true
            if (rebindOnReturn && bound != null) bind()
            rebindOnReturn = false
          }

          override fun onStop(owner: LifecycleOwner) {
            foreground = false
            bound?.let(::interrupted)
          }
        })
  }

  private val ticker =
      object : Runnable {
        override fun run() {
          val current = bound
          when (status.tick(foreground, current?.frames ?: 0L, current?.trouble)) {
            CameraStatus.Action.NONE -> main.postDelayed(this, TICK_MS)
            CameraStatus.Action.REBIND -> {
              Log.w(TAG, "the camera delivers no pictures, opening it again")
              main.postDelayed(this, TICK_MS)
              bind()
            }
            CameraStatus.Action.RELEASE -> {
              request++
              unbind()
            }
          }
        }
      }

  // ---- display ----

  private val displayListener =
      object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit

        override fun onDisplayRemoved(displayId: Int) = Unit

        // Turning the phone from one landscape direction to the other does not reach the activity, only this listener.
        override fun onDisplayChanged(displayId: Int) {
          val current = bound ?: return
          val rotation = displayRotation()
          current.preview.targetRotation = rotation
          current.analysis.targetRotation = rotation
        }
      }

  private fun displayRotation(): Int {
    val display = previews.lastOrNull()?.display ?: displays.getDisplay(Display.DEFAULT_DISPLAY)
    return display?.rotation ?: Surface.ROTATION_0
  }

  // ---- preview views ----

  /** The view attached last shows the camera; when it goes, the one before it (screen transitions overlap). */
  fun attachPreview(view: CameraPreviewView) {
    previews.remove(view)
    previews.add(view)
    bound?.preview?.surfaceProvider = view.surfaceProvider
  }

  fun detachPreview(view: CameraPreviewView) {
    val shown = previews.lastOrNull() === view
    previews.remove(view)
    if (shown) bound?.preview?.surfaceProvider = previews.lastOrNull()?.surfaceProvider
  }

  companion object {
    private const val TAG = "NeonTagVision"
    private const val TICK_MS = 1000L
    private const val FACING_BACK = "environment"
    private const val FACING_FRONT = "user"
  }
}
