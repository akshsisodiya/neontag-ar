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
      let result = try landmarker.detect(videoFrame: try MPImage(pixelBuffer: picture), timestampInMilliseconds: timestamp)
      landmarks.removeAll()
      for person in result.landmarks where person.count >= PoseLandmarks.perPose {
        guard let pose = landmarks.addPose() else { break }
        for i in 0..<PoseLandmarks.perPose {
          let point = person[i]
          landmarks.set(
            pose: pose, landmark: i, x: point.x, y: point.y, z: point.z, visibility: point.visibility?.floatValue,
            presence: point.presence?.floatValue)
        }
      }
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
    queue.async { [self] in engine = nil }
  }

  private func run(_ job: DetectionJob, _ publish: Publish) throws {
    let frame = job.frame
    let width = CVPixelBufferGetWidth(frame.pixels)
    let height = CVPixelBufferGetHeight(frame.pixels)
    guard let engine, let geometry = CropGeometry(crop: job.crop, frameWidth: width, frameHeight: height, maxSize: options.detectMaxSize)
    else { return }
    let picture = try scaler.scale(frame.pixels, geometry)
    let scene = SceneId(detection: job.generation, stream: frame.stream, orientation: frame.orientation)
    let start = hostTimeMs()
    guard try engine.detect(picture, context: TrackingContext(geometry: geometry, scene: scene), timestampMs: frame.captureMs) else { return }
    let info = FrameInfo(
      generation: job.generation, captureMs: frame.captureMs, width: width, height: height, crop: geometry.crop,
      inferenceMs: hostTimeMs() - start, delegate: engine.delegate)
    try PixelBuffers.withPixels(of: picture, readOnly: true) { base, rowBytes in
      publish(info, engine.landmarks, PixelView(data: UnsafeRawPointer(base), width: geometry.width, height: geometry.height, rowBytes: rowBytes))
    }
  }

  /// The simulator's software Metal is no use to MediaPipe.
  private static var gpuUsable: Bool {
    #if targetEnvironment(simulator)
    return false
    #else
    return true
    #endif
  }

  /// Bundle "NeonTagModels" of NeonTagNative.podspec.
  private static func modelPath(_ model: String) -> String? {
    let bundle = Bundle(for: PoseDetector.self)
    guard let url = bundle.url(forResource: "NeonTagModels", withExtension: "bundle") else { return nil }
    return Bundle(url: url)?.path(forResource: "pose_landmarker_\(model)", ofType: "task")
  }
}

/// Host clock in ms: the clock of nowMs() and of the camera's time stamps.
func hostTimeMs() -> Double { CACurrentMediaTime() * 1000 }
