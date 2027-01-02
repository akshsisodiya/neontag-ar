package com.neontag.nativemodules.vision

import android.content.Context
import android.util.Log
import com.google.mediapipe.framework.image.ByteBufferImageBuilder
import com.google.mediapipe.framework.image.MPImage
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.objectdetector.ObjectDetector
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult

/** MediaPipe's ObjectDetector and a second PoseLandmarker for the closer look, both for single pictures. */
class MediaPipeFinder private constructor(private val detector: ObjectDetector, private val closeLook: PoseLandmarker, val onGpu: Boolean) :
    FinderModels {
  /** Inputs of the two models, reused: their synchronous calls are done with them when they return. */
  private val tile = PixelBuffer().apply { resize(TILE_SIZE, TILE_SIZE) }
  private val crop = PixelBuffer().apply { resize(CROP_SIZE, CROP_SIZE) }

  override fun findPeople(picture: PixelImage, part: DoubleArray, tile: Int, rules: FinderRules) {
    check(PictureCut.cut(picture, part, this.tile.pixels, TILE_SIZE, TILE_SIZE)) { "the picture cannot be cut" }
    val result = image(this.tile, TILE_SIZE).use { checkNotNull(detector.detect(it)) { "no result" } }
    for (found in result.detections()) {
      val b = found.boundingBox()
      val score = found.categories().firstOrNull()?.score() ?: 0f
      rules.box(
          tile, b.left.toDouble() / TILE_SIZE, b.top.toDouble() / TILE_SIZE, b.right.toDouble() / TILE_SIZE, b.bottom.toDouble() / TILE_SIZE,
          score.toDouble())
    }
  }

  override fun lookCloser(picture: PixelImage, part: DoubleArray, landmarks: FloatArray): Int {
    check(PictureCut.cut(picture, part, crop.pixels, CROP_SIZE, CROP_SIZE)) { "the picture cannot be cut" }
    return packPoses(image(crop, CROP_SIZE).use { checkNotNull(closeLook.detect(it)) { "no result" } }, landmarks)
  }

  override fun close() {
    closeQuietly(detector)
    closeQuietly(closeLook)
  }

  companion object {
    private const val TAG = "NeonTagVision"
    /** Put there by copyPoseModels in build.gradle. */
    private const val DETECTOR = "models/efficientdet_lite0_int8_v1.tflite"
    /** NT_TILE_SIZE, NT_CROP_SIZE and the settings of both models in cpp/neontag_finder.h. */
    private const val TILE_SIZE = 320
    private const val CROP_SIZE = 256
    private const val MAX_BOXES = 25
    private const val MIN_SCORE = 0.3f
    private const val CROP_CONFIDENCE = 0.2f

    private fun image(buffer: PixelBuffer, size: Int): MPImage =
        ByteBufferImageBuilder(buffer.pixels, size, size, MPImage.IMAGE_FORMAT_RGBA).build()

    private fun closeQuietly(task: AutoCloseable) {
      try {
        task.close()
      } catch (e: Throwable) {
        Log.w(TAG, "could not close the person detector", e)
      }
    }

    /** [task] after one run of it on an empty picture: that shows a broken one, and the first run is a slow one. */
    private fun <T : AutoCloseable> tried(task: T, size: Int, detect: T.(MPImage) -> Any?): T {
      try {
        image(PixelBuffer().apply { resize(size, size) }, size).use { checkNotNull(task.detect(it)) { "no result" } }
      } catch (e: Throwable) {
        closeQuietly(task)
        throw e
      }
      return task
    }

    /**
     * [posePath]: asset of the pose model. [useGpu]: what works for the pose model itself; there may be no room on the GPU for a second one,
     * then it is made on the CPU. Throws when anything is missing or broken.
     */
    fun create(context: Context, posePath: String, useGpu: Boolean): MediaPipeFinder {
      // Says clearly that the file is missing.
      context.assets.open(DETECTOR).close()
      val detector =
          tried(
              ObjectDetector.createFromOptions(
                  context,
                  ObjectDetector.ObjectDetectorOptions.builder()
                      // On the CPU always: the model is made of whole numbers, and the GPU is busy with the pose model and the game.
                      .setBaseOptions(BaseOptions.builder().setModelAssetPath(DETECTOR).setDelegate(Delegate.CPU).build())
                      .setRunningMode(RunningMode.IMAGE)
                      .setScoreThreshold(MIN_SCORE)
                      .setMaxResults(MAX_BOXES)
                      .setCategoryAllowlist(listOf("person"))
                      .build()),
              TILE_SIZE) { detect(it) }
      return try {
        onGpuOrCpu(useGpu) { MediaPipeFinder(detector, createCloseLook(context, posePath, it), it) }
      } catch (e: Throwable) {
        closeQuietly(detector)
        throw e
      }
    }

    private fun createCloseLook(context: Context, posePath: String, useGpu: Boolean): PoseLandmarker =
        tried(
            PoseLandmarker.createFromOptions(
                context,
                PoseLandmarker.PoseLandmarkerOptions.builder()
                    .setBaseOptions(
                        BaseOptions.builder().setModelAssetPath(posePath).setDelegate(if (useGpu) Delegate.GPU else Delegate.CPU).build())
                    .setRunningMode(RunningMode.IMAGE)
                    .setNumPoses(PersonSearch.CLOSER_POSES)
                    .setMinPoseDetectionConfidence(CROP_CONFIDENCE)
                    .setMinPosePresenceConfidence(CROP_CONFIDENCE)
                    .setOutputSegmentationMasks(false)
                    .build()),
            CROP_SIZE) { detect(it) }
  }
}

private const val LANDMARKS = 33

/** Writes the people of [result] one after the other into [out], as many as fit, and returns their number. */
fun packPoses(result: PoseLandmarkerResult, out: FloatArray): Int {
  var count = 0
  for (pose in result.landmarks()) {
    if (pose.size < LANDMARKS || (count + 1) * FrameWriter.LANDMARK_FLOATS > out.size) continue
    val start = count * FrameWriter.LANDMARK_FLOATS
    for (i in 0 until LANDMARKS) {
      val l = pose[i]
      PoseMath.packLandmark(out, start + i * 4, l.x(), l.y(), l.z(), l.visibility().orElse(null), l.presence().orElse(null))
    }
    count++
  }
  return count
}
