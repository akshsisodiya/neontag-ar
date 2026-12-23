import XCTest
@testable import NeonTagLogic

private struct Refused: Error {}

private final class FakeBackend: PoseBackend {
  let delegate: PoseDelegate
  unowned let log: Log
  init(_ delegate: PoseDelegate, _ log: Log) {
    self.delegate = delegate
    self.log = log
  }

  func detect(_ picture: String, timestamp: Int, into landmarks: PoseLandmarks) throws {
    log.calls.append("\(delegate.rawValue) \(picture)")
    log.timestamps.append(timestamp)
    if log.dead === self || log.failing.contains(delegate) {
      // Like MediaPipe: after an error every later call fails too.
      log.dead = self
      throw Refused()
    }
    landmarks.removeAll()
    _ = landmarks.addPose()
  }
}

private final class Log {
  var calls: [String] = []
  var timestamps: [Int] = []
  var failing: Set<PoseDelegate> = []
  var unavailable: Set<PoseDelegate> = []
  var dead: FakeBackend?
  var background = false
}

final class PoseEngineTests: XCTestCase {
  private let log = Log()

  private func engine(_ delegates: [PoseDelegate] = [.gpu, .cpu]) throws -> PoseEngine<FakeBackend> {
    let log = self.log
    let setup = PoseEngine<FakeBackend>.Setup(
      make: { delegate in
        if log.unavailable.contains(delegate) { throw Refused() }
        return FakeBackend(delegate, log)
      }, warmUp: "warm-up", blank: "blank", inBackground: { log.background })
    return try PoseEngine(setup: setup, delegates: delegates, timestampMs: 1000)
  }

  private func context(_ crop: CropRegion = .full, detection: Int = 1, stream: Int = 1, orientation: Int = 3) -> TrackingContext {
    TrackingContext(
      geometry: CropGeometry(crop: crop, frameWidth: 1280, frameHeight: 720, maxSize: 640)!,
      scene: SceneId(detection: detection, stream: stream, orientation: orientation))
  }

  func testDelegateOrder() {
    XCTAssertEqual(PoseDelegate.order(for: "auto", gpuUsable: true), [.gpu, .cpu])
    XCTAssertEqual(PoseDelegate.order(for: "GPU", gpuUsable: true), [.gpu, .cpu])
    XCTAssertEqual(PoseDelegate.order(for: "CPU", gpuUsable: true), [.cpu])
    XCTAssertEqual(PoseDelegate.order(for: "auto", gpuUsable: false), [.cpu])
  }

  func testWarmsUpAndLeavesNobodyBehind() throws {
    let e = try engine()
    XCTAssertEqual(e.delegate, .gpu)
    XCTAssertEqual(log.calls, ["GPU warm-up"])
    XCTAssertEqual(e.landmarks.count, 0)
  }

  func testFallsBackToCpuWhenCreationOrWarmUpFails() throws {
    log.unavailable = [.gpu]
    XCTAssertEqual(try engine().delegate, .cpu)
    log.unavailable = []
    log.failing = [.gpu]
    XCTAssertEqual(try engine().delegate, .cpu)
    log.failing = [.gpu, .cpu]
    XCTAssertThrowsError(try engine())
  }

  func testTrackingIsDroppedWhenTheSceneChanges() throws {
    let e = try engine()
    log.calls = []
    let crop = CropRegion(x: 0.25, y: 0.25, w: 0.5, h: 0.5)
    let steps = [
      context(), context(), context(crop), context(crop), context(crop, orientation: 4), context(crop, stream: 2, orientation: 4),
      context(crop, detection: 2, stream: 2, orientation: 4),
    ]
    for (i, c) in steps.enumerated() { XCTAssertTrue(try e.detect("\(i)", context: c, timestampMs: 2000 + Double(i) * 33)) }
    XCTAssertEqual(log.calls.map { $0.replacingOccurrences(of: "GPU ", with: "") }, ["0", "1", "blank", "2", "3", "blank", "4", "blank", "5", "blank", "6"])
  }

  func testTimestampsAlwaysRise() throws {
    let e = try engine()
    for (i, t) in [1000.2, 1000.9, 500, .nan, 3000.7, 3000.1].enumerated() {
      _ = try e.detect("f", context: context(detection: i), timestampMs: t)
    }
    XCTAssertEqual(log.timestamps, log.timestamps.sorted())
    XCTAssertEqual(Set(log.timestamps).count, log.timestamps.count)
    XCTAssertTrue(log.timestamps.contains(3000))
  }

  func testAFailureMovesToCpuAndRepeatsThePicture() throws {
    let e = try engine()
    log.failing = [.gpu]
    log.calls = []
    XCTAssertTrue(try e.detect("a", context: context(), timestampMs: 2000))
    XCTAssertEqual(log.calls, ["GPU a", "CPU a"])
    XCTAssertEqual(e.delegate, .cpu)
    XCTAssertEqual(e.landmarks.count, 1)
  }

  func testGivesUpAfterThreeRebuilds() throws {
    let e = try engine()
    log.failing = [.gpu, .cpu]
    log.calls = []
    XCTAssertThrowsError(try e.detect("a", context: context(), timestampMs: 2000))
    XCTAssertEqual(log.calls, ["GPU a", "CPU a", "CPU a", "CPU a"])
  }

  func testGpuSurvivesTheBackground() throws {
    let e = try engine()
    log.failing = [.gpu]
    log.background = true
    XCTAssertFalse(try e.detect("a", context: context(), timestampMs: 2000))
    XCTAssertEqual(e.landmarks.count, 0)
    log.background = false
    log.failing = []
    log.calls = []
    XCTAssertTrue(try e.detect("b", context: context(), timestampMs: 9000))
    XCTAssertEqual(log.calls, ["GPU warm-up", "GPU b"])
    XCTAssertEqual(e.delegate, .gpu)
  }

  func testLoadedInTheBackgroundMovesToGpuInTheForeground() throws {
    log.failing = [.gpu]
    log.background = true
    let e = try engine()
    XCTAssertEqual(e.delegate, .cpu)
    XCTAssertTrue(try e.detect("a", context: context(), timestampMs: 2000))
    log.background = false
    log.failing = []
    log.calls = []
    XCTAssertTrue(try e.detect("b", context: context(), timestampMs: 9000))
    XCTAssertTrue(try e.detect("c", context: context(), timestampMs: 9033))
    XCTAssertEqual(log.calls, ["GPU warm-up", "GPU b", "GPU c"])
    XCTAssertEqual(e.delegate, .gpu)
    XCTAssertEqual(log.timestamps, log.timestamps.sorted())
  }

  func testAGpuThatFailsInTheForegroundTooIsTriedOnce() throws {
    log.failing = [.gpu]
    log.background = true
    let e = try engine()
    log.background = false
    log.calls = []
    XCTAssertTrue(try e.detect("a", context: context(), timestampMs: 9000))
    XCTAssertTrue(try e.detect("b", context: context(), timestampMs: 9033))
    XCTAssertEqual(log.calls, ["GPU warm-up", "CPU a", "CPU b"])
    XCTAssertEqual(e.delegate, .cpu)
  }
}
