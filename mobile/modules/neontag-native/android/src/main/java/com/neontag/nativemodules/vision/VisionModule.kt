package com.neontag.nativemodules.vision

import android.Manifest
import android.content.pm.PackageManager
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ArrayBuffer
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import com.neontag.nativemodules.spec.NativeNeonTagVisionSpec
import java.lang.ref.WeakReference

/** Thin JS face of [VisionController]: argument conversion, permission and events only. */
class VisionModule(context: ReactApplicationContext) : NativeNeonTagVisionSpec(context), VisionEvents {

  private val controller = VisionController.get(context)

  override fun getName(): String = NAME

  override fun initialize() {
    super.initialize()
    controller.events = this
    if (granted()) controller.prepareCamera()
  }

  override fun invalidate() {
    // After a reload the new module may have registered already: only the current owner shuts down.
    if (controller.events === this) controller.shutdown()
    super.invalidate()
  }

  /** CLOCK_MONOTONIC in ms, the clock of System.nanoTime(). */
  override fun nowMs(): Double = System.nanoTime() / 1e6

  // ---- permission ----

  private fun granted(): Boolean =
      ContextCompat.checkSelfPermission(reactApplicationContext, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

  override fun getCameraPermission(): String = if (granted()) "granted" else "denied"

  /** Everyone waiting for the answer of the dialog that [askingActivity] shows. */
  private val permissionPromises = ArrayList<Promise>()
  private var askingActivity: WeakReference<Any>? = null

  override fun requestCameraPermission(promise: Promise) {
    if (granted()) return promise.resolve("granted")
    val activity = reactApplicationContext.currentActivity as? PermissionAwareActivity ?: return promise.resolve("denied")
    synchronized(permissionPromises) {
      permissionPromises.add(promise)
      // A second request while the dialog is open would be answered at once, as if the player had refused.
      if (askingActivity?.get() === activity) return
      askingActivity = WeakReference(activity)
    }
    val askedAt = SystemClock.elapsedRealtime()
    val couldExplain = activity.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)
    activity.requestPermissions(
        arrayOf(Manifest.permission.CAMERA),
        PERMISSION_REQUEST,
        object : PermissionListener {
          override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray): Boolean {
            if (requestCode != PERMISSION_REQUEST) return false
            answerPermission(
                permissionAnswer(
                    granted = granted(),
                    interrupted = grantResults.isEmpty(),
                    couldExplain = couldExplain,
                    canExplain = activity.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA),
                    tookMs = SystemClock.elapsedRealtime() - askedAt))
            return true
          }
        })
  }

  private fun answerPermission(answer: String) {
    val waiting =
        synchronized(permissionPromises) {
          askingActivity = null
          permissionPromises.toList().also { permissionPromises.clear() }
        }
    for (promise in waiting) promise.resolve(answer)
  }

  // ---- camera ----

  override fun startCamera(facing: String, promise: Promise) {
    controller.startCamera(facing) { result ->
      result.fold(
          { info ->
            promise.resolve(
                Arguments.createMap().apply {
                  putString("facing", info.facing)
                  putInt("width", info.width)
                  putInt("height", info.height)
                })
          },
          { reject(promise, it, "unknown") })
    }
  }

  override fun stopCamera() = controller.stopCamera()

  // ---- detector ----

  override fun loadDetector(options: ReadableMap, promise: Promise) {
    val parsed =
        DetectorOptions(
            model = if (options.getString("model") == "full") "full" else "lite",
            maxPoses = options.getInt("maxPoses").coerceIn(1, FrameWriter.MAX_POSES),
            detectMaxSize = options.getInt("detectMaxSize").coerceIn(128, 1920),
            delegate = options.getString("delegate") ?: "auto")
    controller.loadDetector(parsed) { result ->
      result.fold(
          { info ->
            promise.resolve(
                Arguments.createMap().apply {
                  putString("delegate", info.delegate)
                  putString("model", info.model)
                })
          },
          { reject(promise, it, "detector_failed") })
    }
  }

  override fun releaseDetector() = controller.releaseDetector()

  override fun startDetection(generation: Double) = controller.startDetection(generation.toInt())

  override fun stopDetection() = controller.stopDetection()

  override fun setCrop(x: Double, y: Double, w: Double, h: Double) = controller.setCrop(x, y, w, h)

  // JS thread. `target` is only valid during this call, which is why the bytes are copied here.
  override fun readFrame(target: ArrayBuffer): Double = controller.readFrame(target.bytes).toDouble()

  // ---- events ----

  override fun frameReady() = emitOnFrameReady()

  override fun detectorError(code: String, message: String) = emitOnDetectorError(failure(code, message))

  override fun cameraState(state: String, code: String, message: String) =
      emitOnCameraState(failure(code, message).apply { putString("state", state) })

  private fun failure(code: String, message: String): WritableMap =
      Arguments.createMap().apply {
        putString("code", code)
        putString("message", message)
      }

  private fun reject(promise: Promise, error: Throwable, fallback: String) =
      promise.reject((error as? VisionException)?.code ?: fallback, error.message ?: error.toString(), error)

  companion object {
    const val NAME = "NeonTagVision"
    private const val PERMISSION_REQUEST = 6701
  }
}
