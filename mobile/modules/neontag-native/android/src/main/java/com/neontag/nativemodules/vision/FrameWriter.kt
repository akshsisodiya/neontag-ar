package com.neontag.nativemodules.vision

import java.nio.ByteBuffer

/** Pixels the detector analysed: 8-bit channels at byte offsets [red], [green], [blue] of every pixel (RGBA: 0, 1, 2). */
class PixelImage(
    val pixels: ByteBuffer,
    val width: Int,
    val height: Int,
    val rowStride: Int,
    val pixelStride: Int = 4,
    val red: Int = 0,
    val green: Int = 1,
    val blue: Int = 2,
)

/** Kotlin face of cpp/neontag_frame.h: writes one result, outfit descriptors included. */
object FrameWriter {
  const val LANDMARK_FLOATS = 33 * 4
  const val MAX_POSES = 8
  /** NT_FRAME_CAPACITY. */
  const val CAPACITY = 16 * 8 + MAX_POSES * ((LANDMARK_FLOATS + 1 + 56 + 1 + 5) * 4 + 72)
  /** Fields of nt_frame_header. */
  const val HEADER_FIELDS = 14

  init {
    System.loadLibrary("neontagframe")
  }

  /**
   * [target]: direct buffer of [CAPACITY] bytes. [header]: the [HEADER_FIELDS] of nt_frame_header in their order. [landmarks]:
   * poses one after the other, 33 x (x, y, z, v). [people]: [FinderRules.PERSON_FLOATS] for each of them, or null when the
   * person finder did not run. [image]: direct pixels, or null for no descriptors. Returns the bytes
   * written, 0 on invalid input.
   */
  fun write(target: ByteBuffer, header: DoubleArray, landmarks: FloatArray, poseCount: Int, people: FloatArray?, image: PixelImage?): Int =
      nativeWrite(
          target, header, landmarks, poseCount, people, image?.pixels, image?.width ?: 0, image?.height ?: 0,
          image?.rowStride ?: 0, image?.pixelStride ?: 0, image?.red ?: 0, image?.green ?: 0, image?.blue ?: 0)

  @JvmStatic
  private external fun nativeWrite(
      target: ByteBuffer, header: DoubleArray, landmarks: FloatArray, poseCount: Int, people: FloatArray?, pixels: ByteBuffer?,
      width: Int, height: Int, rowStride: Int, pixelStride: Int, red: Int, green: Int, blue: Int,
  ): Int
}
