import Foundation

enum PoseDelegate: String {
  case gpu = "GPU"
  case cpu = "CPU"

  /// Order of attempts for the `delegate` option of loadDetector ('auto' | 'GPU' | 'CPU').
  static func order(for option: String, gpuUsable: Bool) -> [PoseDelegate] {
    option != "CPU" && gpuUsable ? [.gpu, .cpu] : [.cpu]
  }
}

/// One loaded pose model on one delegate, in video mode.
protocol PoseBackend: AnyObject {
  associatedtype Picture
  /// Replaces the content of `landmarks` with the people in `picture`. `timestamp` must rise from call to call.
  func detect(_ picture: Picture, timestamp: Int, into landmarks: PoseLandmarks) throws
}

/// The rules around the detector that do not depend on MediaPipe, as in client/src/ar/poseEngine.ts: GPU first with CPU
/// fallback, warm-up, tracking reset, rising time stamps, rebuild after a failure. Used from one queue only.
final class PoseEngine<Backend: PoseBackend> {
  struct Setup {
    let make: (PoseDelegate) throws -> Backend
    /// Grey picture of a realistic size, analysed once before the detector counts as loaded.
    let warmUp: Backend.Picture
    /// Small grey picture without people: makes MediaPipe forget everybody it was tracking.
    let blank: Backend.Picture
    /// The app is in the background, where iOS refuses GPU work: a failure there says nothing about the delegate.
    let inBackground: () -> Bool
  }

  static var maxRebuilds: Int { 3 }

  let landmarks = PoseLandmarks()
  private(set) var delegate: PoseDelegate
  private let setup: Setup
  private var backend: Backend
  private var tracked: TrackingContext?
  private var lastTimestamp = 0
  private var rebuilds = 0
  /// The delegate that failed only because the app was in the background: it gets another chance in the foreground.
  private var refused: PoseDelegate?

  /// Throws the error of the last delegate when none works.
  init(setup: Setup, delegates: [PoseDelegate], timestampMs: Double) throws {
    self.setup = setup
    var failure: Error = PoseEngineError.noDelegate
    for delegate in delegates {
      do {
        backend = try Self.load(delegate, setup, into: landmarks, &lastTimestamp, timestampMs)
        self.delegate = delegate
        return
      } catch {
        failure = error
        if refused == nil, setup.inBackground() { refused = delegate }
      }
    }
    throw failure
  }

  private static func load(
    _ delegate: PoseDelegate, _ setup: Setup, into landmarks: PoseLandmarks, _ lastTimestamp: inout Int, _ timestampMs: Double
  ) throws -> Backend {
    let created = try setup.make(delegate)
    lastTimestamp = timestamp(after: lastTimestamp, for: timestampMs)
    try created.detect(setup.warmUp, timestamp: lastTimestamp, into: landmarks)
    landmarks.removeAll()
    return created
  }

  /// Analyses one picture; the people are in `landmarks` afterwards. Returns false when the frame was given up because
  /// the app is in the background. Throws when the detector is beyond repair.
  func detect(_ picture: Backend.Picture, context: TrackingContext, timestampMs: Double) throws -> Bool {
    retryRefused(timestampMs)
    if let tracked, tracked != context { forgetTracking(timestampMs) }
    tracked = context
    do {
      try run(picture, timestampMs)
      return true
    } catch {
      return try recover(from: error, picture, timestampMs)
    }
  }

  /// Back in the foreground. A failure here is not counted: the detector goes on with what it has.
  private func retryRefused(_ timestampMs: Double) {
    guard let next = refused, !setup.inBackground() else { return }
    do {
      backend = try Self.load(next, setup, into: landmarks, &lastTimestamp, timestampMs)
      delegate = next
      tracked = nil
      refused = nil
    } catch {
      if !setup.inBackground() { refused = nil }
    }
  }

  private func run(_ picture: Backend.Picture, _ timestampMs: Double) throws {
    lastTimestamp = Self.timestamp(after: lastTimestamp, for: timestampMs)
    try backend.detect(picture, timestamp: lastTimestamp, into: landmarks)
  }

  private func forgetTracking(_ timestampMs: Double) {
    // A failure is not fatal here: a real one comes back with the next picture.
    try? run(setup.blank, timestampMs - 1)
  }

  private func recover(from error: Error, _ picture: Backend.Picture, _ timestampMs: Double) throws -> Bool {
    var failure = error
    while true {
      if setup.inBackground() {
        // MediaPipe keeps failing after an error, so this delegate is built anew in the foreground.
        refused = refused ?? delegate
        landmarks.removeAll()
        return false
      }
      guard rebuilds < Self.maxRebuilds else { throw failure }
      rebuilds += 1
      do {
        backend = try setup.make(.cpu)
        delegate = .cpu
        try run(picture, timestampMs)
        return true
      } catch {
        failure = error
      }
    }
  }

  /// MediaPipe wants strictly rising whole milliseconds (nextTimestamp in poseEngine.ts).
  private static func timestamp(after last: Int, for ms: Double) -> Int {
    max(last + 1, ms.isFinite ? Int(ms.rounded(.down)) : 0)
  }
}

enum PoseEngineError: Error {
  case noDelegate
}
