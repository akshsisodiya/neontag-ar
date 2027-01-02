package com.neontag.nativemodules.vision

/** The person detector and the pose model for the closer look. */
interface FinderModels : AutoCloseable {
  /** Searches the [part] (x, y, width, height in px) of [picture] and gives everybody found to [rules] as boxes of [tile]. */
  fun findPeople(picture: PixelImage, part: DoubleArray, tile: Int, rules: FinderRules)

  /** Writes the people in the [part], 0..1 of it, into [landmarks] and returns their number. */
  fun lookCloser(picture: PixelImage, part: DoubleArray, landmarks: FloatArray): Int
}

/** What the people known from the last pictures refer to. */
data class FinderScene(val generation: Int, val camera: Int, val rotation: Int)

/**
 * Finds people whom the pose model misses, the counterpart of run() in client/src/ar/finderEngine.ts. Made on any thread, then used by one.
 */
class PersonSearch(private val rules: FinderRules, private val models: FinderModels, private val now: () -> Double) : AutoCloseable {
  /** Milliseconds of the last picture spent here. */
  var lastMs = 0.0
    private set

  private var scene: FinderScene? = null
  private val part = DoubleArray(4)
  private val closer = FloatArray(CLOSER_POSES * FrameWriter.LANDMARK_FLOATS)

  /**
   * [landmarks] holds [count] skeletons of the pose model and afterwards everybody who was found, with their [people] fields
   * ([FinderRules.PERSON_FLOATS] each). Returns their number, or [FinderRules.OFF]: nothing was changed. [crop]: what the picture shows of the
   * camera picture. [baseMs]: work on this picture without the finder. After an exception [landmarks] is as it was, and this object is of no use.
   */
  fun run(
      picture: PixelImage, crop: Crop, scene: FinderScene, landmarks: FloatArray, count: Int, people: FloatArray, baseMs: Double,
  ): Int {
    lastMs = 0.0
    if (scene != this.scene) rules.reset()
    this.scene = scene
    val start = now()
    val tiles = rules.start(start, baseMs, picture.width, picture.height, crop)
    if (tiles == FinderRules.OFF) return FinderRules.OFF
    for (tile in 0..1) {
      if (tiles and (1 shl tile) == 0) continue
      rules.tile(tile, part)
      models.findPeople(picture, part, tile, rules)
    }
    val searched = now()
    rules.look(landmarks, count)
    if (rules.nextCrop(part)) rules.takeCrop(closer, models.lookCloser(picture, part, closer))
    val end = now()
    val found = rules.finish(end, searched - start, end - searched, landmarks, people)
    lastMs = now() - start
    return found
  }

  fun stats(out: DoubleArray) = rules.stats(out)

  override fun close() {
    try {
      models.close()
    } finally {
      rules.close()
    }
  }

  companion object {
    /** NT_CROP_MAX_POSES. */
    const val CLOSER_POSES = 2
  }
}

/** What [make] gives on the GPU when [useGpu], or else, when that fails too, on the CPU. */
fun <T> onGpuOrCpu(useGpu: Boolean, make: (Boolean) -> T): T {
  if (!useGpu) return make(false)
  return try {
    make(true)
  } catch (onGpu: Throwable) {
    try {
      make(false)
    } catch (e: Throwable) {
      e.addSuppressed(onGpu)
      throw e
    }
  }
}

/** Passes something made on one thread to another one, which may have ended meanwhile. What nobody takes is closed. */
class Handover<T : AutoCloseable> : AutoCloseable {
  private var waiting: T? = null
  private var closed = false

  fun offer(item: T) {
    val unwanted =
        synchronized(this) {
          if (closed) item else waiting.also { waiting = item }
        }
    unwanted?.close()
  }

  @Synchronized fun take(): T? = waiting.also { waiting = null }

  override fun close() {
    val left =
        synchronized(this) {
          closed = true
          waiting.also { waiting = null }
        }
    left?.close()
  }
}

/**
 * Knows whether a call of the person finder never came back. The pose detector is then restarted by NativeVisionPipeline.ts and has to go on
 * without the finder, or it would hang again. Any thread.
 */
class HangWatch {
  private val running = HashMap<Any, Double>()

  fun <T> during(nowMs: Double, work: () -> T): T {
    val call = Any()
    synchronized(running) { running[call] = nowMs }
    try {
      return work()
    } finally {
      synchronized(running) { running.remove(call) }
    }
  }

  fun isStuck(nowMs: Double): Boolean = synchronized(running) { running.values.any { nowMs - it > LIMIT_MS } }

  companion object {
    private const val LIMIT_MS = 5000.0
    /** For all detectors of the app. */
    val finder = HangWatch()
  }
}
