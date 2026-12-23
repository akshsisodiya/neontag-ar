package com.neontag.nativemodules.vision

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Pure parts of the detector loop, the counterparts of client/src/ar/poseEngine.ts and frameMath.ts. */
object PoseMath {
  private const val PLAUSIBLE_AGE_NS = 2_000_000_000L

  /** Writes one landmark (x, y, z, v) at [offset]: v = min(visibility, presence), a missing score counts as 1. */
  fun packLandmark(out: FloatArray, offset: Int, x: Float, y: Float, z: Float, visibility: Float?, presence: Float?) {
    val vis = if (visibility != null && visibility.isFinite()) visibility else 1f
    val pres = if (presence != null && presence.isFinite()) presence else 1f
    out[offset] = x
    out[offset + 1] = y
    out[offset + 2] = if (z.isFinite()) z else 0f
    out[offset + 3] = min(vis, pres).coerceIn(0f, 1f)
  }

  /**
   * When a picture was taken, in ms on the clock of System.nanoTime(). Cameras stamp frames with that clock or, when
   * [realtime], with elapsedRealtimeNanos(), which also counts sleep. Some phones declare the wrong one, so an age that
   * makes no sense is tried with the other clock; when both fail, the arrival time is the best guess.
   */
  fun captureTimeMs(timestampNs: Long, realtime: Boolean, nanoTime: Long, elapsedRealtimeNanos: Long): Double {
    val monotonicAge = nanoTime - timestampNs
    val realtimeAge = elapsedRealtimeNanos - timestampNs
    val declared = if (realtime) realtimeAge else monotonicAge
    val other = if (realtime) monotonicAge else realtimeAge
    val age = if (plausible(declared)) declared else if (plausible(other)) other else 0L
    return (nanoTime - age) / 1e6
  }

  private fun plausible(age: Long): Boolean = age in 0..PLAUSIBLE_AGE_NS
}

/** What the tracking state of the previous frame refers to. */
data class TrackingContext(
    val crop: Crop,
    val inputWidth: Int,
    val inputHeight: Int,
    /** Of startDetection(). */
    val generation: Int,
    /** Counts camera starts. */
    val camera: Int,
    val rotation: Int,
) {
  /** Whether MediaPipe has to forget the people of [previous] first (trackingResetNeeded() in poseEngine.ts). */
  fun needsResetAfter(previous: TrackingContext?): Boolean =
      previous != null &&
          (generation != previous.generation ||
              camera != previous.camera ||
              rotation != previous.rotation ||
              inputWidth != previous.inputWidth ||
              inputHeight != previous.inputHeight ||
              !crop.near(previous.crop))
}

/** detectForVideo() needs strictly rising timestamps (ms). */
class VideoClock {
  private var last = 0L

  fun next(ms: Double): Long {
    last = max(last + 1, if (ms.isFinite()) floor(ms).toLong() else 0L)
    return last
  }
}
