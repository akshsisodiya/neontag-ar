package com.neontag.nativemodules.vision

import android.content.Context
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES20
import android.util.Log
import com.google.mediapipe.framework.image.ByteBufferImageBuilder
import com.google.mediapipe.framework.image.MPImage
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.concurrent.thread

/** RGBA pixels without row padding. Grows as needed and is reused. */
class PixelBuffer {
  private var storage = ByteBuffer.allocateDirect(0)
  /** MediaPipe insists on a buffer of exactly width x height x 4 bytes. */
  var pixels: ByteBuffer = storage
    private set

  fun resize(width: Int, height: Int): ByteBuffer {
    val bytes = width * height * 4
    if (pixels.capacity() == bytes) return pixels
    if (storage.capacity() < bytes) storage = ByteBuffer.allocateDirect(bytes)
    storage.clear()
    storage.limit(bytes)
    pixels = storage.slice()
    return pixels
  }

  fun fill(value: Byte): PixelBuffer {
    for (i in 0 until pixels.capacity()) pixels.put(i, value)
    return this
  }
}

/** One camera frame on its way through the detector. */
class InputFrame {
  val buffer = PixelBuffer()
  lateinit var geometry: FrameGeometry
  var captureMs = 0.0
  var generation = 0
  var camera = 0
}

/** Result of one frame, reused for the next one. */
class PoseResult {
  /** 33 x (x, y, z, v) per person. */
  val landmarks = FloatArray(FrameWriter.MAX_POSES * FrameWriter.LANDMARK_FLOATS)
  var count = 0
  /** What the person finder says about each of them ([FinderRules.PERSON_FLOATS]); only when [found]. */
  val people = FloatArray(FrameWriter.MAX_POSES * FinderRules.PERSON_FLOATS)
  var found = false
  var inferenceMs = 0.0
  var gpu = false
  /** [FinderRules.stats]; the first value is -1 while the finder is not loaded. */
  val finder = DoubleArray(4)
}

interface PoseEngineListener {
  /** [result] is only valid during the call. */
  fun onPoses(engine: PoseEngine, frame: InputFrame, result: PoseResult)

  /** The engine gave up and has ended. */
  fun onEngineFailed(engine: PoseEngine, error: VisionException)
}

/**
 * One loaded pose detector with its own thread, the counterpart of client/src/ar/poseEngine.ts. Every MediaPipe call is
 * made on that thread. A detector that hangs cannot be stopped: [close] returns at once and the thread, its frames and the
 * detector are freed if the call ever returns. The next detector is a new PoseEngine.
 */
class PoseEngine(private val context: Context, private val options: DetectorOptions, private val listener: PoseEngineListener) {
  /** Camera frames waiting for this detector. */
  val frames = LatestMailbox { InputFrame() }
  val detectMaxSize: Int
    get() = options.detectMaxSize

  private val modelPath = "models/pose_landmarker_${options.model}.task"
  @Volatile private var closed = false
  private var landmarker: PoseLandmarker? = null
  private var gpu = false
  private var rebuilds = 0
  private var previous: TrackingContext? = null
  private val clock = VideoClock()
  private val result = PoseResult()
  /** Finds people whom the pose model misses. Extra: without it the game goes on with the pose model alone. */
  private var finder: PersonSearch? = null
  private val loadedFinder = Handover<PersonSearch>()
  /** The finder's closer look may run on the GPU: when it breaks there, it is loaded once more for the CPU. */
  @Volatile private var finderOnGpu = false
  /** Pictures analysed so far, up to [FinderRules.LOAD_AFTER]. */
  private var pictures = 0
  /** Milliseconds that reading the clothes took in the last picture. */
  private var readMs = 0.0
  private val blank by lazy { PixelBuffer().apply { resize(BLANK_SIZE, BLANK_SIZE) }.fill(GREY) }

  /** Creates and warms up the detector; [done] is called on the detector thread before any frame is analysed. */
  fun start(done: (Result<DetectorInfo>) -> Unit) {
    thread(name = "NeonTagDetector", isDaemon = true) { run(done) }
  }

  fun close() {
    closed = true
    frames.close()
  }

  private fun run(done: (Result<DetectorInfo>) -> Unit) {
    try {
      val loaded = runCatching { load() }
      done(loaded)
      if (loaded.isFailure) return
      while (true) {
        val frame = frames.take() ?: break
        try {
          analyse(frame)
        } finally {
          frames.discard(frame)
        }
      }
    } catch (e: Throwable) {
      Log.w(TAG, "pose detection failed", e)
      if (!closed) listener.onEngineFailed(this, VisionException("detector_failed", describe(e), e))
    } finally {
      close()
      closeLandmarker()
      closeFinder()
      loadedFinder.close()
    }
  }

  // ---- loading ----

  private fun load(): DetectorInfo {
    val path = modelPath
    try {
      context.assets.open(path).close()
    } catch (e: IOException) {
      throw VisionException("model_missing", "The app does not contain $path.", e)
    }
    val order =
        when {
          options.delegate == "CPU" -> listOf(false)
          options.delegate == "auto" && !hasHardwareGl() -> listOf(false)
          else -> listOf(true, false)
        }
    var last: Throwable? = null
    for (useGpu in order) {
      if (closed) throw VisionException("detector_failed", "Loading was cancelled.")
      try {
        create(useGpu)
        return DetectorInfo(if (useGpu) "GPU" else "CPU", options.model)
      } catch (e: Throwable) {
        Log.w(TAG, "${if (useGpu) "GPU" else "CPU"} pose detector unavailable", e)
        closeLandmarker()
        last = e
      }
    }
    throw VisionException("detector_failed", "Could not create the pose detector (${last?.let(::describe)}).", last)
  }

  /** Creates the detector and runs it once, so that shaders are compiled and a broken delegate shows up now. */
  private fun create(useGpu: Boolean) {
    val base =
        BaseOptions.builder()
            .setModelAssetPath(modelPath)
            .setDelegate(if (useGpu) Delegate.GPU else Delegate.CPU)
            .build()
    val created =
        PoseLandmarker.createFromOptions(
            context,
            PoseLandmarker.PoseLandmarkerOptions.builder()
                .setBaseOptions(base)
                .setRunningMode(RunningMode.VIDEO)
                .setNumPoses(options.maxPoses)
                .setMinPoseDetectionConfidence(CONFIDENCE)
                .setMinPosePresenceConfidence(CONFIDENCE)
                .setMinTrackingConfidence(CONFIDENCE)
                .setOutputSegmentationMasks(false)
                .build())
    landmarker = created
    gpu = useGpu
    // The new detector has not seen any frame.
    previous = null
    val warmUp = PixelBuffer().apply { resize(WARMUP_WIDTH, WARMUP_HEIGHT) }.fill(GREY)
    detect(warmUp.pixels, WARMUP_WIDTH, WARMUP_HEIGHT, System.nanoTime() / 1e6)
  }

  private fun closeLandmarker() {
    val old = landmarker ?: return
    landmarker = null
    try {
      old.close()
    } catch (e: Throwable) {
      Log.w(TAG, "could not close the pose detector", e)
    }
  }

  // ---- frames ----

  private fun analyse(frame: InputFrame) {
    val startedAt = nowMs()
    val detected =
        try {
          detectFrame(frame)
        } catch (e: Throwable) {
          recover(e, frame)
        }
    if (closed) return
    result.count = packPoses(detected, result.landmarks)
    result.inferenceMs = nowMs() - startedAt
    findMissedPeople(frame)
    if (closed) return
    result.gpu = gpu
    val foundAt = nowMs()
    listener.onPoses(this, frame, result)
    readMs = nowMs() - foundAt
    if (pictures < FinderRules.LOAD_AFTER && ++pictures == FinderRules.LOAD_AFTER) loadFinder(gpu)
  }

  // ---- people whom the pose model misses ----

  /** Any failure switches the finder off and leaves the people of the pose model as they are. */
  private fun findMissedPeople(frame: InputFrame) {
    result.found = false
    result.finder.fill(0.0)
    result.finder[0] = -1.0
    val search = finder ?: loadedFinder.take()?.also { finder = it } ?: return
    val g = frame.geometry
    try {
      val count =
          HangWatch.finder.during(nowMs()) {
            search.run(
                PixelImage(frame.buffer.pixels, g.inputWidth, g.inputHeight, g.inputWidth * 4), g.crop,
                FinderScene(frame.generation, frame.camera, g.rotation), result.landmarks, result.count, result.people,
                result.inferenceMs + readMs)
          }
      if (count != FinderRules.OFF) {
        result.count = count
        result.found = true
      }
      search.stats(result.finder)
      result.inferenceMs += search.lastMs
    } catch (e: Throwable) {
      Log.w(TAG, "going on without the person detector", e)
      closeFinder()
      if (finderOnGpu) loadFinder(useGpu = false)
    }
  }

  /**
   * After the first pictures, and once more after a failure on the GPU. On a thread of its own: the pose model goes on meanwhile, even when
   * loading hangs. Not with a lower priority: the threads that MediaPipe starts here would keep it for the detector's whole life.
   */
  private fun loadFinder(useGpu: Boolean) {
    if (HangWatch.finder.isStuck(nowMs())) {
      Log.w(TAG, "going on without the person detector: it hung before")
      return
    }
    finderOnGpu = false
    thread(name = "NeonTagFinderLoader", isDaemon = true) {
      try {
        HangWatch.finder.during(nowMs()) {
          if (!closed) {
            val models = MediaPipeFinder.create(context, modelPath, useGpu)
            val rules =
                try {
                  NativeFinder()
                } catch (e: Throwable) {
                  models.close()
                  throw e
                }
            finderOnGpu = models.onGpu
            loadedFinder.offer(PersonSearch(rules, models, ::nowMs))
          }
        }
      } catch (e: Throwable) {
        Log.w(TAG, "going on without the person detector", e)
      }
    }
  }

  private fun closeFinder() {
    val old = finder ?: return
    finder = null
    try {
      old.close()
    } catch (e: Throwable) {
      Log.w(TAG, "could not close the person detector", e)
    }
  }

  // ---- the pose model ----

  private fun nowMs() = System.nanoTime() / 1e6

  private fun detectFrame(frame: InputFrame): PoseLandmarkerResult {
    val g = frame.geometry
    val current = TrackingContext(g.crop, g.inputWidth, g.inputHeight, frame.generation, frame.camera, g.rotation)
    if (current.needsResetAfter(previous)) detect(blank.pixels, BLANK_SIZE, BLANK_SIZE, frame.captureMs - 1)
    previous = current
    return detect(frame.buffer.pixels, g.inputWidth, g.inputHeight, frame.captureMs)
  }

  private fun detect(pixels: ByteBuffer, width: Int, height: Int, ms: Double): PoseLandmarkerResult {
    val image = ByteBufferImageBuilder(pixels, width, height, MPImage.IMAGE_FORMAT_RGBA).build()
    // Without an error listener MediaPipe throws; no result at all is a failure too.
    return image.use { checkNotNull(checkNotNull(landmarker).detectForVideo(it, clock.next(ms))) { "no result" } }
  }

  /** Driver errors: rebuild the detector, GPU -> CPU, and analyse the same frame again. */
  private fun recover(error: Throwable, frame: InputFrame): PoseLandmarkerResult {
    var last = error
    while (!closed && rebuilds < MAX_REBUILDS) {
      rebuilds++
      Log.w(TAG, "detection failed on ${if (gpu) "GPU" else "CPU"}, rebuilding on CPU", last)
      try {
        closeLandmarker()
        create(useGpu = false)
        return detectFrame(frame)
      } catch (e: Throwable) {
        last = e
      }
    }
    throw last
  }

  private fun describe(e: Throwable): String = e.message ?: e.javaClass.simpleName

  companion object {
    private const val TAG = "NeonTagVision"
    private const val CONFIDENCE = 0.5f
    private const val MAX_REBUILDS = 3
    private const val GREY: Byte = 128.toByte()
    /** Size of the empty frame that makes MediaPipe forget the people it follows. */
    private const val BLANK_SIZE = 64
    private const val WARMUP_WIDTH = 320
    private const val WARMUP_HEIGHT = 180
    private val SOFTWARE_GL = Regex("swiftshader|llvmpipe|softpipe|software|basic render", RegexOption.IGNORE_CASE)

    /** False on emulators and the like, where OpenGL runs on the CPU and is slower than MediaPipe's CPU code. */
    private val hardwareGl: Boolean by lazy {
      val renderer = runCatching { glRenderer() }.getOrNull()
      renderer != null && !SOFTWARE_GL.containsMatchIn(renderer)
    }

    private fun hasHardwareGl() = hardwareGl

    private fun glRenderer(): String? {
      val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
      val version = IntArray(2)
      if (!EGL14.eglInitialize(display, version, 0, version, 1)) return null
      val configs = arrayOfNulls<EGLConfig>(1)
      val found = IntArray(1)
      val wanted =
          intArrayOf(
              EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT, EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
              EGL14.EGL_NONE)
      if (!EGL14.eglChooseConfig(display, wanted, 0, configs, 0, 1, found, 0) || found[0] == 0) return null
      val context =
          EGL14.eglCreateContext(
              display, configs[0], EGL14.EGL_NO_CONTEXT, intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0)
      val surface =
          EGL14.eglCreatePbufferSurface(
              display, configs[0], intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0)
      try {
        if (!EGL14.eglMakeCurrent(display, surface, surface, context)) return null
        return GLES20.glGetString(GLES20.GL_RENDERER)
      } finally {
        // The display is shared with the user interface: it must not be terminated.
        EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
        EGL14.eglDestroySurface(display, surface)
        EGL14.eglDestroyContext(display, context)
        EGL14.eglReleaseThread()
      }
    }
  }
}
