package com.neontag.nativemodules.vision

import java.nio.ByteBuffer

/** Kotlin face of cpp/resample.h (same library as [FrameWriter]). */
object Resampler {
  init {
    System.loadLibrary("neontagframe")
  }

  /** Fills [target] with the detector input described by [geometry]. False when a buffer is too small or not direct. */
  fun resample(source: ByteBuffer, sourceStride: Int, geometry: FrameGeometry, target: ByteBuffer): Boolean =
      nativeResample(
          source, geometry.bufferWidth, geometry.bufferHeight, sourceStride, geometry.toBuffer, target,
          geometry.inputWidth, geometry.inputHeight)

  @JvmStatic
  private external fun nativeResample(
      source: ByteBuffer, sourceWidth: Int, sourceHeight: Int, sourceStride: Int, toSource: DoubleArray,
      target: ByteBuffer, targetWidth: Int, targetHeight: Int,
  ): Boolean
}
