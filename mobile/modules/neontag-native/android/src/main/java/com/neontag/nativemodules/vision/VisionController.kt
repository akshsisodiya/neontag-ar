package com.neontag.nativemodules.vision

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.camera.core.ImageProxy
import java.nio.ByteBuffer

class CameraInfo(val facing: String, val width: Int, val height: Int)

class DetectorOptions(val model: String, val maxPoses: Int, val detectMaxSize: Int, val delegate: String)

class DetectorInfo(val delegate: String, val model: String)

/** Failure with one of the codes listed in src/specs/NativeNeonTagVision.ts. */
class VisionException(val code: String, message: String, cause: Throwable? = null) : Exception(message, cause)

/** Events for JS; may be called from any thread. */
interface VisionEvents {
  fun frameReady()

  fun detectorError(code: String, message: String)

  fun cameraState(state: String, code: String, message: String)
}

/**
 * Connects the camera, the detector and the result slot (docs/design/native-app.md, "Vision contract"). One camera and one
 * detector per app, shared by the module and the preview view.
 *
 * Threads: JS module queue -> this class; main thread -> [CameraSession]; camera thread -> [onFrame], which prepares the
 * detector's input; one thread per [PoseEngine] -> [onPoses].
 */
class VisionController private constructor(private val appContext: Context) : PoseEngineListener {

  @Volatile var events: VisionEvents? = null
  private val results = ResultSlot(FrameWriter.CAPACITY) { events?.frameReady() }
  private val main = Handler(Looper.getMainLooper())
  private val camera =
      CameraSession(
          appContext,
          { state, error -> events?.cameraState(state, error?.code ?: "", error?.message ?: "") },
          ::onFrame)

  /** Guards which detector is in charge and whether its results are wanted; never held during a detection. */
  private val lock = Any()
  @Volatile private var active: PoseEngine? = null
  private var loading: PoseEngine? = null
  /** Of startDetection(); null = not analysing. */
  @Volatile private var generation: Int? = null
  @Volatile private var crop = Crop.FULL

  // ---- camera ----

  /** Not at once: the first screen comes first. */
  fun prepareCamera() {
    main.postDelayed({ camera.prepare() }, PREPARE_AFTER_MS)
  }

  fun startCamera(facing: String, done: (Result<CameraInfo>) -> Unit) {
    main.post { camera.start(facing, done) }
  }

  fun stopCamera() {
    main.post { camera.stop() }
  }

  /** The preview view is on screen / gone. Main thread. */
  fun attachPreview(view: CameraPreviewView) = camera.attachPreview(view)

  fun detachPreview(view: CameraPreviewView) = camera.detachPreview(view)

  // ---- detector ----

  /** The current detector keeps working until the new one is ready. */
  fun loadDetector(options: DetectorOptions, done: (Result<DetectorInfo>) -> Unit) {
    val engine = PoseEngine(appContext, options, this)
    synchronized(lock) {
      loading?.close()
      loading = engine
    }
    engine.start { result ->
      val current =
          synchronized(lock) {
            val current = loading === engine
            if (current) {
              loading = null
              if (result.isSuccess) {
                active?.close()
                active = engine
              }
            }
            current
          }
      if (current) {
        done(result)
      } else {
        engine.close()
        done(Result.failure(VisionException("detector_failed", "Loading was cancelled.")))
      }
    }
  }

  fun releaseDetector() =
      synchronized(lock) {
        loading?.close()
        loading = null
        active?.close()
        active = null
      }

  // ---- detection ----

  fun startDetection(generation: Int) =
      synchronized(lock) {
        this.generation = generation
        active?.frames?.clear()
        results.clear()
      }

  fun stopDetection() =
      synchronized(lock) {
        generation = null
        active?.frames?.clear()
        results.clear()
      }

  fun setCrop(x: Double, y: Double, w: Double, h: Double) {
    crop = Crop(x, y, w, h)
  }

  fun readFrame(target: ByteBuffer): Int = results.read(target)

  /** Camera thread: rotates, crops and scales the picture into a free slot of the detector. */
  private fun onFrame(image: ImageProxy, camera: Int, realtimeClock: Boolean) {
    val generation = generation ?: return
    val engine = active ?: return
    val frame = engine.frames.acquire() ?: return
    var ready = false
    try {
      ready = fill(frame, engine, image, realtimeClock)
      frame.generation = generation
      frame.camera = camera
    } catch (e: RuntimeException) {
      // Must not end the camera thread; when it keeps happening, JS notices that no results arrive.
      Log.e(TAG, "could not read a camera picture", e)
    } finally {
      if (ready) engine.frames.publish(frame) else engine.frames.discard(frame)
    }
  }

  private var geometry: FrameGeometry? = null
  private var geometryMaxSize = 0
  private var reportedBadFrame = false

  private fun fill(frame: InputFrame, engine: PoseEngine, image: ImageProxy, realtimeClock: Boolean): Boolean {
    val rotation = image.imageInfo.rotationDegrees
    val crop = crop
    val known = geometry
    val g =
        if (known != null && geometryMaxSize == engine.detectMaxSize && known.matches(image.width, image.height, rotation, crop))
            known
        else
            FrameGeometry(image.width, image.height, rotation, crop, engine.detectMaxSize).also {
              geometry = it
              geometryMaxSize = engine.detectMaxSize
            }
    val plane = image.planes[0]
    val target = frame.buffer.resize(g.inputWidth, g.inputHeight)
    frame.geometry = g
    frame.captureMs =
        PoseMath.captureTimeMs(
            image.imageInfo.timestamp, realtimeClock, System.nanoTime(), SystemClock.elapsedRealtimeNanos())
    val ok = plane.pixelStride == 4 && Resampler.resample(plane.buffer, plane.rowStride, g, target)
    if (!ok && !reportedBadFrame) {
      reportedBadFrame = true
      Log.e(TAG, "unusable camera picture ${image.width}x${image.height}, stride ${plane.pixelStride}/${plane.rowStride}")
    }
    return ok
  }

  private val header = DoubleArray(FrameWriter.HEADER_FIELDS)

  override fun onPoses(engine: PoseEngine, frame: InputFrame, result: PoseResult) {
    // Also keeps a replaced detector that is still finishing from writing at the same time as the new one.
    synchronized(lock) {
      if (engine !== active || frame.generation != generation) return
      val g = frame.geometry
      header[0] = frame.generation.toDouble()
      header[1] = frame.captureMs
      header[2] = g.width.toDouble()
      header[3] = g.height.toDouble()
      header[4] = g.crop.x
      header[5] = g.crop.y
      header[6] = g.crop.w
      header[7] = g.crop.h
      header[8] = result.inferenceMs
      header[9] = if (result.gpu) 1.0 else 0.0
      result.finder.copyInto(header, 10)
      val image = PixelImage(frame.buffer.pixels, g.inputWidth, g.inputHeight, g.inputWidth * 4)
      results.publish {
        FrameWriter.write(it, header, result.landmarks, result.count, if (result.found) result.people else null, image)
      }
    }
  }

  override fun onEngineFailed(engine: PoseEngine, error: VisionException) {
    synchronized(lock) {
      if (engine !== active) return
      active = null
    }
    events?.detectorError(error.code, error.message ?: "")
  }

  /** The JS runtime is going away (reload, app closed): stop everything and drop the listener. */
  fun shutdown() {
    events = null
    stopDetection()
    stopCamera()
    releaseDetector()
  }

  companion object {
    private const val TAG = "NeonTagVision"

    private const val PREPARE_AFTER_MS = 2000L

    @Volatile private var instance: VisionController? = null

    fun get(context: Context): VisionController =
        instance ?: synchronized(this) { instance ?: VisionController(context.applicationContext).also { instance = it } }
  }
}
