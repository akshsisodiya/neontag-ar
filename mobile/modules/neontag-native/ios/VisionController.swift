import AVFoundation
import Foundation
import UIKit

/// Events for JS; may be called from any thread.
@objc(NTVisionEvents)
public protocol VisionEvents: AnyObject {
  @objc func frameReady()
  @objc(detectorErrorWithCode:message:) func detectorError(code: String, message: String)
  @objc(cameraStateChanged:code:message:) func cameraState(_ state: String, code: String, message: String)
}

@objc(NTCameraInfo)
public final class CameraInfo: NSObject {
  @objc public let facing: String
  @objc public let width: Int
  @objc public let height: Int

  init(facing: String, width: Int, height: Int) {
    self.facing = facing
    self.width = width
    self.height = height
  }
}

/// Connects camera, detector and JS (docs/design/native-app.md, "Vision contract"). No method waits for the camera or the
/// detector; all of them may be called from any thread.
@objc(NTVisionController)
public final class VisionController: NSObject {
  /// One camera and one detector per app, shared by the module and the preview view.
  @objc public static let shared = VisionController()

  private struct State {
    weak var events: VisionEvents?
    var detector: PoseDetector?
    /// Rises with every loadDetector / releaseDetector: a load that finishes after a newer call is thrown away.
    var load = 0
    /// nil while detection is stopped.
    var generation: Int?
    var crop = CropRegion.full
    var background = false
  }

  private let camera = CameraSession()
  private let lock = NSLock()
  private var state = State()
  /// ResultSlot has one writer at a time, but an abandoned detector may wake up beside the new one.
  private let publishLock = NSLock()
  private lazy var results = ResultSlot(capacity: FrameWriter.capacity) { [weak self] in self?.events?.frameReady() }

  override private init() {
    super.init()
    _ = results
    camera.delegate = self
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(enteredBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(entersForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
  }

  @objc public var events: VisionEvents? {
    get { withState { $0.events } }
    set { withState { $0.events = newValue } }
  }

  /// Host clock in ms: the clock of the camera's time stamps.
  @objc public func nowMs() -> Double { hostTimeMs() }

  private func withState<T>(_ body: (inout State) -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body(&state)
  }

  // iOS refuses GPU work in the background.
  @objc private func enteredBackground() { withState { $0.background = true } }

  @objc private func entersForeground() { withState { $0.background = false } }

  // MARK: Permission

  @objc public func cameraPermission() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return "granted"
    case .notDetermined: return "denied"
    // iOS asks only once; after that only the Settings app helps.
    default: return "blocked"
    }
  }

  @objc public func requestCameraPermission(done: @escaping (String) -> Void) {
    AVCaptureDevice.requestAccess(for: .video) { _ in done(self.cameraPermission()) }
  }

  // MARK: Camera

  /// `done` gets either the info, or an error code and message.
  @objc public func startCamera(facing: String, done: @escaping (CameraInfo?, String?, String?) -> Void) {
    camera.start(facing: facing) { result in
      switch result {
      case .success(let info): done(info, nil, nil)
      case .failure(let failure): done(nil, failure.code, failure.message)
      }
    }
  }

  @objc public func stopCamera() { camera.stop() }

  // MARK: Detector

  /// `done` gets either the delegate in use ("GPU" / "CPU"), or an error code and message.
  @objc public func loadDetector(
    model: String, maxPoses: Int, detectMaxSize: Int, delegate: String,
    done: @escaping (String?, String?, String?) -> Void
  ) {
    let options = DetectorOptions(model: model, maxPoses: maxPoses, detectMaxSize: detectMaxSize, delegate: delegate)
    let next = PoseDetector(options: options) { [weak self] in self?.withState { $0.background } ?? true }
    let load = withState { state -> Int in
      state.load += 1
      return state.load
    }
    next.load { [self] result in
      switch result {
      case .success(let used):
        let (current, old) = withState { state -> (Bool, PoseDetector?) in
          guard state.load == load else { return (false, nil) }
          let old = state.detector
          state.detector = next
          return (true, old)
        }
        old?.retire()
        if current {
          done(used.rawValue, nil, nil)
        } else {
          next.retire()
          done(nil, "detector_failed", "Another call replaced this one.")
        }
      case .failure(let failure):
        next.retire()
        done(nil, failure.code, failure.message)
      }
    }
  }

  @objc public func releaseDetector() {
    let old = withState { state -> PoseDetector? in
      state.load += 1
      defer { state.detector = nil }
      return state.detector
    }
    old?.retire()
  }

  @objc public func startDetection(generation: Int) {
    withState { $0.generation = generation }
    results.clear()
  }

  @objc public func stopDetection() {
    withState { $0.generation = nil }
    results.clear()
  }

  @objc public func setCrop(x: Double, y: Double, w: Double, h: Double) {
    withState { $0.crop = CropRegion(x: x, y: y, w: w, h: h) }
  }

  @objc(readFrameInto:capacity:)
  public func readFrame(into target: UnsafeMutableRawPointer, capacity: Int) -> Int {
    results.read(into: target, capacity: capacity)
  }

  private func publish(_ info: FrameInfo, _ landmarks: PoseLandmarks, _ pixels: PixelView, from detector: PoseDetector) {
    publishLock.lock()
    defer { publishLock.unlock() }
    // Stopped, restarted or replaced while the detection ran.
    guard withState({ $0.generation == info.generation && $0.detector === detector }) else { return }
    results.publish { FrameWriter.write(info, landmarks: landmarks, pixels: pixels, to: $0, capacity: $1) }
  }

  private func detectorFailed(_ detector: PoseDetector, _ error: Error) {
    let current = withState { state -> Bool in
      guard state.detector === detector else { return false }
      state.detector = nil
      return true
    }
    detector.retire()
    if current { events?.detectorError(code: "detector_failed", message: error.localizedDescription) }
  }

  // MARK: Preview (main thread)

  @MainActor func attachPreview(_ view: CameraPreviewView) { view.show(camera.previewLayer) }

  @MainActor func detachPreview(_ view: CameraPreviewView) {
    // Another view may have taken the layer already.
    if camera.previewLayer.superlayer === view.layer { camera.previewLayer.removeFromSuperlayer() }
  }

  /// The JS runtime is going away (reload): stop everything and drop the listener.
  @objc public func shutdown() {
    events = nil
    stopDetection()
    stopCamera()
    releaseDetector()
  }
}

extension VisionController: CameraSessionDelegate {
  func cameraSession(_ session: CameraSession, didCapture frame: CameraFrame) {
    let next = withState { state -> (PoseDetector, DetectionJob)? in
      guard let detector = state.detector, let generation = state.generation, !state.background else { return nil }
      return (detector, DetectionJob(frame: frame, generation: generation, crop: state.crop))
    }
    guard let (detector, job) = next else { return }
    detector.analyse(
      job, publish: { [self] info, landmarks, pixels in publish(info, landmarks, pixels, from: detector) },
      failed: { [self] error in detectorFailed(detector, error) })
  }

  func cameraSession(_ session: CameraSession, changedTo state: String, failure: CameraFailure?) {
    events?.cameraState(state, code: failure?.code ?? "", message: failure?.message ?? "")
  }
}
