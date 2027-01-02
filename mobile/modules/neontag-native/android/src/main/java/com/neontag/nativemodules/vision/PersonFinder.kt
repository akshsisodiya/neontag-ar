package com.neontag.nativemodules.vision

import java.nio.ByteBuffer

/** The rules of cpp/neontag_finder.h, which explains the functions. Parts of the picture are x, y, width, height in px. One thread at a time. */
interface FinderRules : AutoCloseable {
  fun reset()

  /** Bits of the tiles to search, or [OFF]. */
  fun start(nowMs: Double, baseMs: Double, width: Int, height: Int, crop: Crop): Int

  fun tile(tile: Int, out: DoubleArray)

  /** Corners 0..1 of the tile. */
  fun box(tile: Int, x0: Double, y0: Double, x1: Double, y1: Double, score: Double)

  fun look(landmarks: FloatArray, count: Int)

  fun nextCrop(out: DoubleArray): Boolean

  fun takeCrop(landmarks: FloatArray, count: Int)

  /** Fills both arrays and returns the number of people. */
  fun finish(nowMs: Double, searchMs: Double, closerMs: Double, landmarks: FloatArray, people: FloatArray): Int

  /** every, then ms of the pose model, the detector and the closer look. */
  fun stats(out: DoubleArray)

  companion object {
    /** NT_FINDER_OFF: too slow here, use the skeletons as they are. */
    const val OFF = -1
    /** Fields of nt_person. */
    const val PERSON_FLOATS = 6
    /** NT_FINDER_AFTER. */
    const val LOAD_AFTER = 5
  }
}

/** [FinderRules] in C++ (same library as [FrameWriter]). */
class NativeFinder : FinderRules {
  private var handle = nativeCreate()

  override fun reset() = nativeReset(open())

  override fun start(nowMs: Double, baseMs: Double, width: Int, height: Int, crop: Crop): Int =
      nativeStart(open(), nowMs, baseMs, width, height, crop.x, crop.y, crop.w, crop.h)

  override fun tile(tile: Int, out: DoubleArray) = nativeTile(open(), tile, out)

  override fun box(tile: Int, x0: Double, y0: Double, x1: Double, y1: Double, score: Double) =
      nativeBox(open(), tile, x0, y0, x1, y1, score)

  override fun look(landmarks: FloatArray, count: Int) = nativeLook(open(), landmarks, count)

  override fun nextCrop(out: DoubleArray): Boolean = nativeNextCrop(open(), out)

  override fun takeCrop(landmarks: FloatArray, count: Int) = nativeTakeCrop(open(), landmarks, count)

  override fun finish(nowMs: Double, searchMs: Double, closerMs: Double, landmarks: FloatArray, people: FloatArray): Int =
      nativeFinish(open(), nowMs, searchMs, closerMs, landmarks, people)

  override fun stats(out: DoubleArray) = nativeStats(open(), out)

  override fun close() {
    val old = handle
    handle = 0
    if (old != 0L) nativeDestroy(old)
  }

  private fun open(): Long {
    check(handle != 0L) { "the person finder is closed" }
    return handle
  }

  companion object {
    init {
      System.loadLibrary("neontagframe")
    }

    @JvmStatic private external fun nativeCreate(): Long

    @JvmStatic private external fun nativeDestroy(handle: Long)

    @JvmStatic private external fun nativeReset(handle: Long)

    @JvmStatic
    private external fun nativeStart(
        handle: Long, nowMs: Double, baseMs: Double, width: Int, height: Int, x: Double, y: Double, w: Double, h: Double,
    ): Int

    @JvmStatic private external fun nativeTile(handle: Long, tile: Int, out: DoubleArray)

    @JvmStatic
    private external fun nativeBox(handle: Long, tile: Int, x0: Double, y0: Double, x1: Double, y1: Double, score: Double)

    @JvmStatic private external fun nativeLook(handle: Long, landmarks: FloatArray, count: Int)

    @JvmStatic private external fun nativeNextCrop(handle: Long, out: DoubleArray): Boolean

    @JvmStatic private external fun nativeTakeCrop(handle: Long, landmarks: FloatArray, count: Int)

    @JvmStatic
    private external fun nativeFinish(
        handle: Long, nowMs: Double, searchMs: Double, closerMs: Double, landmarks: FloatArray, people: FloatArray,
    ): Int

    @JvmStatic private external fun nativeStats(handle: Long, out: DoubleArray)
  }
}

/** Kotlin face of nt_cut(). */
object PictureCut {
  init {
    System.loadLibrary("neontagframe")
  }

  /**
   * Scales the [part] (x, y, width, height) of [picture] to [width] x [height] pixels without row padding, black where it reaches over the edge.
   * Upright, unmirrored and with the colours in the same order, like [picture]. False when a buffer does not fit.
   */
  fun cut(picture: PixelImage, part: DoubleArray, target: ByteBuffer, width: Int, height: Int): Boolean =
      nativeCut(picture.pixels, picture.width, picture.height, picture.rowStride, part[0], part[1], part[2], part[3], target, width, height)

  @JvmStatic
  private external fun nativeCut(
      picture: ByteBuffer, width: Int, height: Int, rowStride: Int, x: Double, y: Double, w: Double, h: Double, target: ByteBuffer,
      targetWidth: Int, targetHeight: Int,
  ): Boolean
}
