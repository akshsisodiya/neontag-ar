package com.neontag.nativemodules.vision

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/** Region of the upright camera frame, normalized. */
data class Crop(val x: Double, val y: Double, val w: Double, val h: Double) {

  /** Same region as far as MediaPipe's tracking is concerned (sameCrop() in poseEngine.ts). */
  fun near(o: Crop): Boolean =
      abs(x - o.x) < EPSILON && abs(y - o.y) < EPSILON && abs(w - o.w) < EPSILON && abs(h - o.h) < EPSILON

  companion object {
    private const val EPSILON = 1e-6
    val FULL = Crop(0.0, 0.0, 1.0, 1.0)
  }
}

/**
 * How one camera buffer becomes the detector's input: rotated upright, cropped and scaled down in one step.
 *
 * [rotation] is the clockwise rotation (0, 90, 180, 270) that makes the buffer upright on the display. Buffers are never
 * mirrored, for the front camera either.
 */
class FrameGeometry(val bufferWidth: Int, val bufferHeight: Int, val rotation: Int, val crop: Crop, maxSize: Int) {
  /** Size of the upright camera frame. */
  val width: Int
  val height: Int
  /** Size of the detector input, computed like cropGeometry() in client/src/ar/frameMath.ts. */
  val inputWidth: Int
  val inputHeight: Int

  /**
   * Continuous buffer position of the input position (i, j), both with pixel centres at +0.5:
   * x = m0 + m1 i + m2 j, y = m3 + m4 i + m5 j.
   */
  val toBuffer: DoubleArray

  init {
    require(bufferWidth > 0 && bufferHeight > 0) { "empty camera frame" }
    require(rotation == 0 || rotation == 90 || rotation == 180 || rotation == 270) { "rotation $rotation" }
    val turned = rotation == 90 || rotation == 270
    width = if (turned) bufferHeight else bufferWidth
    height = if (turned) bufferWidth else bufferHeight
    val sw = max(1.0, crop.w * width)
    val sh = max(1.0, crop.h * height)
    val scale = min(1.0, maxSize / max(sw, sh))
    inputWidth = max(1, roundLikeJs(sw * scale))
    inputHeight = max(1, roundLikeJs(sh * scale))

    // Upright position: u = u0 + du i, v = v0 + dv j.
    val u0 = crop.x * width
    val v0 = crop.y * height
    val du = sw / inputWidth
    val dv = sh / inputHeight
    toBuffer =
        when (rotation) {
          90 -> doubleArrayOf(v0, 0.0, dv, bufferHeight - u0, -du, 0.0)
          180 -> doubleArrayOf(bufferWidth - u0, -du, 0.0, bufferHeight - v0, 0.0, -dv)
          270 -> doubleArrayOf(bufferWidth - v0, 0.0, -dv, u0, du, 0.0)
          else -> doubleArrayOf(u0, du, 0.0, v0, 0.0, dv)
        }
  }

  /** The same geometry again? Lets the caller keep the object between frames. */
  fun matches(bufferWidth: Int, bufferHeight: Int, rotation: Int, crop: Crop): Boolean =
      this.bufferWidth == bufferWidth && this.bufferHeight == bufferHeight && this.rotation == rotation && this.crop == crop

  private fun roundLikeJs(v: Double): Int = floor(v + 0.5).toInt()
}
