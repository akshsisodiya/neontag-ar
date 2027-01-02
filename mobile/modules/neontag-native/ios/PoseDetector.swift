import CoreVideo
import Foundation
import MediaPipeTasksVision
import QuartzCore

struct DetectorOptions {
  let model: String
  let maxPoses: Int
  let detectMaxSize: Int
  let delegate: String
}

struct DetectorFailure: Error {
  let code: String
  let message: String
}

/// One camera frame on its way to the detector.
struct CameraFrame {
  /// Upright, not mirrored, BGRA.
  let pixels: CVPixelBuffer
  let captureMs: Double
  /// Changes with every camera start or switch.
  let stream: Int
  /// Raw value of the display orientation the frame was rotated for.
  let orientation: Int
}

struct DetectionJob {
  let frame: CameraFrame
  let generation: Int
  let crop: CropRegion
}

/// MediaPipe's PoseLandmarker in video mode. The synchronous call keeps pixels, landmarks and tracking resets in step.
final class LandmarkerBackend: PoseBackend {
  private let landmarker: PoseLandmarker

  init(modelPath: String, maxPoses: Int, delegate: PoseDelegate) throws {
    let options = PoseLandmarkerOptions()
    options.baseOptions.modelAssetPath = modelPath
    options.baseOptions.delegate = delegate == .gpu ? .GPU : .CPU
    options.runningMode = .video
    options.numPoses = maxPoses
    options.minPoseDetectionConfidence = 0.5
    options.minPosePresenceConfidence = 0.5
    options.minTrackingConfidence = 0.5
    options.shouldOutputSegmentationMasks = false
    landmarker = try PoseLandmarker(options: options)
  }

  func detect(_ picture: CVPixelBuffer, timestamp: Int, into landmarks: PoseLandmarks) throws {
    // MediaPipe returns autoreleased objects; without the pool they would pile up on this queue.
    try autoreleasepool {
      landmarks.take(try landmarker.detect(videoFrame: try MPImage(pixelBuffer: picture), timestampInMilliseconds: timestamp))
    }
  }
}

/// A loaded detector with its own queue. When a detection hangs, the whole object is abandoned and a new one takes over;
/// nothing ever waits for this queue.
final class PoseDetector {
  /// Writes one result; called on the detector queue with the pixels that were analysed (only valid during the call).
  typealias Publish = (FrameInfo, PoseLandmarks, PixelView) -> Void

  private let options: DetectorOptions
  private let inBackground: () -> Bool
  private let queue = DispatchQueue(label: "neontag.detector", qos: .userInitiated, autoreleaseFrequency: .workItem)
  private let lock = NSLock()
  private var busy = false
  private var retired = false
  // Detector queue only.
  private var engine: PoseEngine<LandmarkerBackend>?
  private let scaler = FrameScaler()
  /// Finds people whom the pose model misses. Extra: without it the game goes on with the pose model alone.
  private var finder: PersonSearch<MediaPipeFinder>?
  private var loading = FinderLoading()
  /// The finder's closer look uses the GPU.
  private var finderOnGpu = false
  /// Milliseconds that reading the clothes took in the last picture.
  private var readMs = 0.0

  init(options: DetectorOptions, inBackground: @escaping () -> Bool) {
    self.options = options
    self.inBackground = inBackground
  }

  /// `done` runs on the detector queue.
  func load(done: @escaping (Result<PoseDelegate, DetectorFailure>) -> Void) {
    queue.async { [self] in
      guard let path = Self.modelPath(options.model) else {
        return done(.failure(DetectorFailure(code: "model_missing", message: "The pose model \"\(options.model)\" is not in the app.")))
      }
      do {
        let options = self.options
        let setup = PoseEngine<LandmarkerBackend>.Setup(
          make: { try LandmarkerBackend(modelPath: path, maxPoses: options.maxPoses, delegate: $0) },
          warmUp: try PixelBuffers.grey(width: 320, height: 180), blank: try PixelBuffers.grey(width: 64, height: 64),
          inBackground: inBackground)
        let created = try PoseEngine(
          setup: setup, delegates: PoseDelegate.order(for: options.delegate, gpuUsable: Self.gpuUsable), timestampMs: hostTimeMs())
        engine = created
        done(.success(created.delegate))
      } catch {
        done(.failure(DetectorFailure(code: "detector_failed", message: error.localizedDescription)))
      }
    }
  }

  /// Analyses the frame unless a detection is running: then the frame is dropped, so the next one is always recent.
  func analyse(_ job: DetectionJob, publish: @escaping Publish, failed: @escaping (Error) -> Void) {
    lock.lock()
    let free = !busy && !retired
    if free { busy = true }
    lock.unlock()
    guard free else { return }
    queue.async { [self] in
      defer {
        lock.lock()
        busy = false
        lock.unlock()
      }
      do {
        try run(job, publish)
      } catch {
        failed(error)
      }
    }
  }

  /// Never used again. Frees the model as soon as a running detection is over.
  func retire() {
    lock.lock()
    retired = true
    lock.unlock()
    queue.async { [self] in
      engine = nil
      finder = nil
    }
  }

  private func run(_ job: DetectionJob, _ publish: Publish) throws {
    let arrived = hostTimeMs()
    let frame = job.frame
    let width = CVPixelBufferGetWidth(frame.pixels)
    let height = CVPixelBufferGetHeight(frame.pixels)
    guard let engine, let geometry = CropGeometry(crop: job.crop, frameWidth: width, frameHeight: height, maxSize: options.detectMaxSize)
    else { return }
    let picture = try scaler.scale(frame.pixels, geometry)
    let scene = SceneId(detection: job.generation, stream: frame.stream, orientation: frame.orientation)
    let start = hostTimeMs()
    guard try engine.detect(picture, context: TrackingContext(geometry: geometry, scene: scene), timestampMs: frame.captureMs) else { return }
    let inferenceMs = hostTimeMs() - start
    try PixelBuffers.withPixels(of: picture, readOnly: true) { base, rowBytes in
      let pixels = PixelView(data: UnsafeRawPointer(base), width: geometry.width, height: geometry.height, rowBytes: rowBytes)
      let finderMs = findMissedPeople(pixels, geometry.crop, scene, engine.landmarks, baseMs: hostTimeMs() - arrived + readMs)
      let info = FrameInfo(
        generation: job.generation, captureMs: frame.captureMs, width: width, height: height, crop: geometry.crop,
        inferenceMs: inferenceMs + finderMs, delegate: engine.delegate, finder: finder?.stats)
      let found = hostTimeMs()
      publish(info, engine.landmarks, pixels)
      readMs = hostTimeMs() - found
    }
    loadFinderWhenDue(engine.delegate)
  }

  // MARK: People whom the pose model misses

  /// Returns the milliseconds it took. Any failure switches the finder off and leaves the landmarks of the pose model as they are.
  private func findMissedPeople(
    _ pixels: PixelView, _ crop: CropRegion, _ scene: SceneId, _ landmarks: PoseLandmarks, baseMs: Double
  ) -> Double {
    guard let finder else { return 0 }
    do {
      try HangWatch.finder.during(self, nowMs: hostTimeMs()) {
        try finder.run(pixels, crop: crop, scene: scene, landmarks: landmarks, baseMs: baseMs)
      }
      return finder.lastMs
    } catch {
      self.finder = nil
      finderFailed(error, onGpu: finderOnGpu)
      return 0
    }
  }

  /// After the first pictures, on a queue of its own: the pose model goes on meanwhile, even when loading hangs.
  private func loadFinderWhenDue(_ delegate: PoseDelegate) {
    guard finder == nil, loading.isDue() else { return }
    guard !HangWatch.finder.isStuck(nowMs: hostTimeMs()), let detectorPath = Self.path("efficientdet_lite0_int8_v1", "tflite"),
      let posePath = Self.modelPath(options.model)
    else {
      NSLog("[vision] going on without the person detector: not in the app, or it hung before")
      return loading.failed(inBackground: false, onGpu: false)
    }
    let useGpu = delegate == .gpu && !loading.cpuOnly
    let inBackground = inBackground
    // Not a lower priority: the threads that MediaPipe starts here keep it for the detector's whole life.
    DispatchQueue(label: "neontag.finder", qos: .userInitiated, autoreleaseFrequency: .workItem).async { [weak self] in
      let owner = NSObject()
      let loaded = HangWatch.finder.during(owner, nowMs: hostTimeMs()) {
        Result { try MediaPipeFinder(detectorPath: detectorPath, posePath: posePath, useGpu: useGpu, inBackground: inBackground) }
      }
      self?.adopt(loaded)
    }
  }

  private func adopt(_ loaded: Result<MediaPipeFinder, Error>) {
    queue.async { [self] in
      lock.lock()
      let wanted = !retired
      lock.unlock()
      guard wanted else { return }
      switch loaded {
      case .success(let models):
        finder = PersonSearch(models: models, now: hostTimeMs)
        finderOnGpu = models.onGpu
      // The CPU was tried too.
      case .failure(let error): finderFailed(error, onGpu: false)
      }
    }
  }

  private func finderFailed(_ error: Error, onGpu: Bool) {
    NSLog("[vision] going on without the person detector: %@", error.localizedDescription)
    loading.failed(inBackground: inBackground(), onGpu: onGpu)
  }

  /// The simulator's software Metal is no use to MediaPipe.
  private static var gpuUsable: Bool {
    #if targetEnvironment(simulator)
    return false
    #else
    return true
    #endif
  }

  private static func modelPath(_ model: String) -> String? { path("pose_landmarker_\(model)", "task") }

  /// Bundle "NeonTagModels" of NeonTagNative.podspec.
  private static func path(_ file: String, _ type: String) -> String? {
    let bundle = Bundle(for: PoseDetector.self)
    guard let url = bundle.url(forResource: "NeonTagModels", withExtension: "bundle") else { return nil }
    return Bundle(url: url)?.path(forResource: file, ofType: type)
  }
}

/// Host clock in ms: the clock of nowMs() and of the camera's time stamps.
func hostTimeMs() -> Double { CACurrentMediaTime() * 1000 }
