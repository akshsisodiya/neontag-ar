import AVFoundation
import UIKit

struct CameraFailure: Error {
  let code: String
  let message: String
}

protocol CameraSessionDelegate: AnyObject {
  /// Camera queue: return quickly.
  func cameraSession(_ session: CameraSession, didCapture frame: CameraFrame)
  /// 'running' | 'interrupted' | 'failed'
  func cameraSession(_ session: CameraSession, changedTo state: String, failure: CameraFailure?)
}

/// The camera and its preview layer. Everything that can block runs on `queue`; `start` and `stop` may be called from any
/// thread and take effect in call order.
final class CameraSession: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  typealias Started = (Result<CameraInfo, CameraFailure>) -> Void

  /// The first frame has to arrive in this time, spent in the foreground; then the camera is opened once more.
  private static let startTimeout = 20.0
  private static let orientationPollInterval = 0.25

  /// Belongs to the session from the beginning, so showing it never waits for the camera. Main thread, except for its
  /// connection, which belongs to `queue` like the rest of the session.
  let previewLayer: AVCaptureVideoPreviewLayer
  weak var delegate: CameraSessionDelegate?

  private let session = AVCaptureSession()
  private let output = AVCaptureVideoDataOutput()
  private let queue = DispatchQueue(label: "neontag.camera", qos: .userInitiated)
  private let frameQueue = DispatchQueue(label: "neontag.camera.frames", qos: .userInitiated, autoreleaseFrequency: .workItem)

  // Main thread.
  private var orientationTimer: Timer?

  // `queue`.
  private var input: AVCaptureDeviceInput?
  private var facing = "environment"
  private var orientation = AVCaptureVideoOrientation.landscapeRight
  private var pending: Started?
  private var deadline = StartDeadline()
  private var wanted = false
  private var interrupted = false
  private var takenByAnotherApp = false
  private var configured = false

  // `lock`: shared with the frame queue.
  private let lock = NSLock()
  private var connection: AVCaptureConnection?
  private var stream = 0
  private var reportNextFrame = false

  override init() {
    previewLayer = AVCaptureVideoPreviewLayer(session: session)
    previewLayer.videoGravity = .resizeAspectFill
    super.init()
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(wasInterrupted), name: .AVCaptureSessionWasInterrupted, object: session)
    center.addObserver(self, selector: #selector(interruptionEnded), name: .AVCaptureSessionInterruptionEnded, object: session)
    center.addObserver(self, selector: #selector(runtimeError), name: .AVCaptureSessionRuntimeError, object: session)
    center.addObserver(self, selector: #selector(enteredBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
    center.addObserver(self, selector: #selector(entersForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
  }

  func start(facing: String, done: @escaping Started) {
    // The display orientation can only be read on the main thread; stop() takes the same way to keep the order.
    DispatchQueue.main.async { [self] in
      let current = Self.displayOrientation()
      startOrientationTimer()
      queue.async { [self] in
        if let current { orientation = current }
        open(facing, done)
      }
    }
  }

  func stop() {
    DispatchQueue.main.async { [self] in
      orientationTimer?.invalidate()
      orientationTimer = nil
      queue.async { [self] in
        finish(.failure(CameraFailure(code: "cancelled", message: "The camera was stopped.")))
        close()
      }
    }
  }

  // MARK: Session (`queue`)

  private func open(_ facing: String, _ done: @escaping Started) {
    finish(.failure(CameraFailure(code: "cancelled", message: "Another camera start replaced this one.")))
    pending = done
    do {
      try configure(facing)
    } catch {
      return fail(error as? CameraFailure ?? Self.failure(error))
    }
    wanted = true
    setReportNextFrame(true)
    if !session.isRunning { session.startRunning() }
    failWhenLate(deadline.begin())
  }

  private func failWhenLate(_ ticket: Int?) {
    guard let ticket else { return }
    queue.asyncAfter(deadline: .now() + Self.startTimeout) { [weak self] in
      guard let self, self.deadline.isLate(ticket) else { return }
      if !self.takenByAnotherApp, let next = self.deadline.again() {
        if self.session.isRunning { self.session.stopRunning() }
        self.setReportNextFrame(true)
        self.session.startRunning()
        return self.failWhenLate(next)
      }
      self.fail(
        self.takenByAnotherApp
          ? CameraFailure(code: "in_use", message: "Another app is using the camera.")
          : CameraFailure(code: "unknown", message: "The camera sends no pictures."))
    }
  }

  private func configure(_ facing: String) throws {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
      throw CameraFailure(code: "denied", message: "The camera permission is missing.")
    }
    let position: AVCaptureDevice.Position = facing == "user" ? .front : .back
    if input?.device.position == position, configured { return }
    guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position) else {
      throw CameraFailure(code: "not_found", message: "This device has no such camera.")
    }
    let next = try AVCaptureDeviceInput(device: device)

    session.beginConfiguration()
    defer { session.commitConfiguration() }
    configured = false
    setConnection(nil)
    if let input { session.removeInput(input) }
    input = nil
    // Every camera supports .high, not every one 1280x720; the picture shape is the same for preview and detection.
    session.sessionPreset = .high
    guard session.canAddInput(next) else { throw CameraFailure(code: "unsupported", message: "The camera cannot be used.") }
    session.addInput(next)
    input = next
    if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
    if !session.outputs.contains(output) {
      output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
      output.alwaysDiscardsLateVideoFrames = true
      output.setSampleBufferDelegate(self, queue: frameQueue)
      guard session.canAddOutput(output) else { throw CameraFailure(code: "unsupported", message: "The camera pictures cannot be read.") }
      session.addOutput(output)
    }
    guard let connection = output.connection(with: .video) else {
      throw CameraFailure(code: "unsupported", message: "The camera pictures cannot be read.")
    }
    self.facing = facing == "user" ? "user" : "environment"
    setMirrored(connection, false)
    if let preview = previewLayer.connection { setMirrored(preview, position == .front) }
    applyOrientation()
    setConnection(connection)
    configured = true
  }

  private func close() {
    wanted = false
    takenByAnotherApp = false
    setReportNextFrame(false)
    if session.isRunning { session.stopRunning() }
  }

  private func fail(_ failure: CameraFailure) {
    close()
    if pending != nil { finish(.failure(failure)) } else { delegate?.cameraSession(self, changedTo: "failed", failure: failure) }
  }

  private func finish(_ result: Result<CameraInfo, CameraFailure>) {
    let done = pending
    pending = nil
    deadline.end()
    done?(result)
  }

  private func setMirrored(_ connection: AVCaptureConnection, _ mirrored: Bool) {
    guard connection.isVideoMirroringSupported else { return }
    connection.automaticallyAdjustsVideoMirroring = false
    connection.isVideoMirrored = mirrored
  }

  /// The camera system turns the pictures; both landscape directions and portrait then look the same to the detector.
  private func applyOrientation() {
    for connection in [output.connection(with: .video), previewLayer.connection] {
      guard let connection, connection.isVideoOrientationSupported, connection.videoOrientation != orientation else { continue }
      connection.videoOrientation = orientation
    }
  }

  // MARK: Frames

  /// A new connection starts a new stream: frames of the previous camera that are still on their way are dropped.
  private func setConnection(_ next: AVCaptureConnection?) {
    lock.lock()
    connection = next
    stream += 1
    lock.unlock()
  }

  /// The next picture means that the camera runs (again).
  private func setReportNextFrame(_ report: Bool) {
    lock.lock()
    reportNextFrame = report
    lock.unlock()
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
    guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    lock.lock()
    let current = connection === self.connection
    let stream = self.stream
    let report = current && reportNextFrame
    if report { reportNextFrame = false }
    lock.unlock()
    guard current else { return }
    if report {
      let width = CVPixelBufferGetWidth(pixels)
      let height = CVPixelBufferGetHeight(pixels)
      queue.async { [weak self] in self?.framesArrived(stream, width, height) }
    }
    let stamp = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer)) * 1000
    delegate?.cameraSession(
      self,
      didCapture: CameraFrame(
        pixels: pixels, captureMs: captureTime(stampMs: stamp, nowMs: hostTimeMs()), stream: stream,
        orientation: connection.videoOrientation.rawValue))
  }

  private func framesArrived(_ stream: Int, _ width: Int, _ height: Int) {
    lock.lock()
    let current = stream == self.stream
    lock.unlock()
    guard wanted, current else { return }
    interrupted = false
    takenByAnotherApp = false
    if pending != nil {
      finish(.success(CameraInfo(facing: facing, width: width, height: height)))
    } else {
      delegate?.cameraSession(self, changedTo: "running", failure: nil)
    }
  }

  // MARK: Interruptions

  /// Background, a phone call, another app beside this one, or an overheated phone. The session goes on by itself.
  @objc private func wasInterrupted(_ notification: Notification) {
    let reason = (notification.userInfo?[AVCaptureSessionInterruptionReasonKey] as? Int)
      .flatMap { AVCaptureSession.InterruptionReason(rawValue: $0) }
    queue.async { [self] in
      takenByAnotherApp = reason == .videoDeviceInUseByAnotherClient
      interrupt()
    }
  }

  @objc private func interruptionEnded(_ notification: Notification) {
    // "running" is only reported with the first picture.
    queue.async { [self] in
      takenByAnotherApp = false
      guard wanted else { return }
      setReportNextFrame(true)
      if !session.isRunning { session.startRunning() }
      failWhenLate(deadline.renew())
    }
  }

  @objc private func enteredBackground() {
    queue.async { [self] in deadline.enterBackground() }
  }

  @objc private func entersForeground() {
    queue.async { [self] in failWhenLate(deadline.enterForeground()) }
  }

  @objc private func runtimeError(_ notification: Notification) {
    let error = notification.userInfo?[AVCaptureSessionErrorKey] as? Error
    queue.async { [self] in
      guard wanted else { return }
      if let error = error as? AVError, error.code == .mediaServicesWereReset {
        interrupt()
        setReportNextFrame(true)
        session.startRunning()
      } else {
        fail(error.map(Self.failure) ?? CameraFailure(code: "unknown", message: "The camera stopped."))
      }
    }
  }

  private func interrupt() {
    guard wanted else { return }
    let first = !interrupted
    interrupted = true
    // Pictures that are still on their way do not mean that it is over.
    setReportNextFrame(false)
    if first && pending == nil { delegate?.cameraSession(self, changedTo: "interrupted", failure: nil) }
  }

  private static func failure(_ error: Error) -> CameraFailure {
    let code: String
    switch (error as? AVError)?.code {
    case .applicationIsNotAuthorizedToUseDevice?: code = "denied"
    case .deviceAlreadyUsedByAnotherSession?, .deviceInUseByAnotherApplication?: code = "in_use"
    case .deviceNotConnected?, .deviceWasDisconnected?: code = "not_found"
    default: code = "unknown"
    }
    return CameraFailure(code: code, message: error.localizedDescription)
  }

  // MARK: Orientation (main thread)

  /// iOS tells views nothing when the phone turns from one landscape direction to the other (same size), hence the timer.
  @MainActor private func startOrientationTimer() {
    guard orientationTimer == nil else { return }
    let timer = Timer(timeInterval: Self.orientationPollInterval, target: self, selector: #selector(checkOrientation), userInfo: nil, repeats: true)
    RunLoop.main.add(timer, forMode: .common)
    orientationTimer = timer
  }

  @MainActor @objc private func checkOrientation() {
    guard let current = Self.displayOrientation() else { return }
    queue.async { [self] in
      guard current != orientation else { return }
      orientation = current
      session.beginConfiguration()
      applyOrientation()
      session.commitConfiguration()
    }
  }

  @MainActor private static func displayOrientation() -> AVCaptureVideoOrientation? {
    switch displayInterfaceOrientation() {
    case .landscapeLeft?: return .landscapeLeft
    case .landscapeRight?: return .landscapeRight
    case .portrait?: return .portrait
    case .portraitUpsideDown?: return .portraitUpsideDown
    default: return nil
    }
  }
}

/// How the app is shown now; nil before it has a window.
@MainActor func displayInterfaceOrientation() -> UIInterfaceOrientation? {
  let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
  return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.interfaceOrientation
}
