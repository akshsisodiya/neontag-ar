import NeonTagFrame
import XCTest
@testable import NeonTagLogic

private struct Broken: Error {}

/// People at fixed places of the camera picture, and a clock that only the models move.
private final class FakeModels: FinderModels {
  var now = 10_000.0
  var detectorMs = 10.0
  var cropMs = 10.0
  /// Box of a person in the analysed picture, px.
  var person: (x0: Double, y0: Double, x1: Double, y1: Double)?
  /// Shoulders and hips in the closer look, 0..1 of it.
  var closer: [(Float, Float)]?
  var brokenDetector = false
  var brokenCloseLook = false
  var searched: [PicturePart] = []
  var looked: [PicturePart] = []

  func findPeople(in picture: PixelView, part: PicturePart) throws -> [PersonBox] {
    searched.append(part)
    now += detectorMs
    if brokenDetector { throw Broken() }
    guard let p = person, p.x1 > part.x, p.x0 < part.x + part.width else { return [] }
    return [
      PersonBox(
        x0: (p.x0 - part.x) / part.width, y0: (p.y0 - part.y) / part.height, x1: (p.x1 - part.x) / part.width, y1: (p.y1 - part.y) / part.height,
        score: 0.8)
    ]
  }

  func lookCloser(at picture: PixelView, part: PicturePart, into landmarks: PoseLandmarks) throws {
    looked.append(part)
    now += cropMs
    if brokenCloseLook { throw Broken() }
    landmarks.removeAll()
    guard let closer, let pose = landmarks.addPose() else { return }
    for i in 0..<PoseLandmarks.perPose { landmarks.set(pose: pose, landmark: i, x: 0.5, y: 0.5, z: 0, visibility: 0, presence: 1) }
    for (i, p) in zip([11, 12, 23, 24], closer) { landmarks.set(pose: pose, landmark: i, x: p.0, y: p.1, z: 0, visibility: 0.9, presence: 1) }
  }
}

final class PersonSearchTests: XCTestCase {
  private let models = FakeModels()
  private lazy var search = PersonSearch(models: models) { [models] in models.now }
  private let pixels = UnsafeMutableRawPointer.allocate(byteCount: 640 * 360 * 4, alignment: 8)
  private let scene = SceneId(detection: 1, stream: 1, orientation: 1)

  override func tearDown() { pixels.deallocate() }

  private func play(crop: CropRegion = .full, scene: SceneId? = nil, skeletons: Int = 0, baseMs: Double = 20, gap: Double = 60) throws -> PoseLandmarks {
    let landmarks = PoseLandmarks()
    for n in 0..<skeletons {
      let pose = landmarks.addPose()!
      let x = 0.1 + Float(n) * 0.2
      for i in 0..<PoseLandmarks.perPose { landmarks.set(pose: pose, landmark: i, x: x, y: 0.5, z: 0, visibility: 0.1, presence: 1) }
      for (i, dx, y) in [(11, 0.02, 0.3), (12, -0.02, 0.3), (23, 0.015, 0.5), (24, -0.015, 0.5)] as [(Int, Float, Float)] {
        landmarks.set(pose: pose, landmark: i, x: x + dx, y: y, z: 0, visibility: 0.9, presence: 1)
      }
    }
    models.now += gap
    try search.run(
      PixelView(data: UnsafeRawPointer(pixels), width: 640, height: 360, rowBytes: 640 * 4), crop: crop, scene: scene ?? self.scene, landmarks: landmarks,
      baseMs: baseMs)
    return landmarks
  }

  private func box(_ landmarks: PoseLandmarks, _ i: Int = 0) -> [Float] {
    guard i < landmarks.count, let p = landmarks.people?[i] else { return [] }
    return [p.x * 640, p.y * 360, (p.x + p.w) * 640, (p.y + p.h) * 360].map { ($0 * 100).rounded() / 100 }
  }

  func testASecondBoxMakesAPerson() throws {
    models.person = (500, 100, 540, 200)
    XCTAssertEqual(try play().count, 0)
    // Both squares at the start; the detector runs in every second picture and searches the same square again for the second box.
    XCTAssertEqual(models.searched, [PicturePart(x: 0, y: 0, width: 360, height: 360), PicturePart(x: 280, y: 0, width: 360, height: 360)])
    XCTAssertEqual(models.looked, [PicturePart(x: 455, y: 85, width: 130, height: 130)])
    XCTAssertEqual(try play().count, 0)
    XCTAssertEqual(models.searched.count, 2)
    let found = try play()
    XCTAssertEqual(models.searched.last, PicturePart(x: 280, y: 0, width: 360, height: 360))
    XCTAssertEqual(found.count, 1)
    XCTAssertEqual(box(found), [500, 100, 540, 200])
    XCTAssertEqual(found.people?[0].found_by, Float(NT_FOUND_BOX))
    XCTAssertEqual(found.people?[0].readable, 1)
    // Left shoulder: at the right of the picture, 20 % down.
    XCTAssertEqual(found.values[11 * 4] * 640, 528.4, accuracy: 0.01)
    XCTAssertEqual(found.values[11 * 4 + 1] * 360, 120, accuracy: 0.01)
    XCTAssertEqual(found.values[11 * 4 + 3], 0.6)
    XCTAssertEqual(found.values[3], 0)
    let stats = search.stats
    XCTAssertEqual([stats.every, stats.pose_ms, stats.detector_ms, stats.crop_ms], [2, 20, 10, 10])
  }

  func testASkeletonFromTheCloserLook() throws {
    models.person = (500, 100, 540, 200)
    models.closer = [(0.6, 0.27), (0.4, 0.27), (0.56, 0.5), (0.44, 0.5)]
    let found = try play()
    XCTAssertEqual(found.count, 1)
    XCTAssertEqual(found.people?[0].found_by, Float(NT_FOUND_CROP))
    XCTAssertEqual(found.values[44] * 640, 533, accuracy: 0.01)
    XCTAssertEqual(found.values[45] * 360, 120.1, accuracy: 0.01)
    XCTAssertEqual(search.lastMs, 30)
  }

  func testSkeletonsPassThroughUnchanged() throws {
    let before = try play(skeletons: 3)
    XCTAssertEqual(before.count, 3)
    let foundBy = (0..<3).map { before.people?[$0].found_by }
    XCTAssertEqual(foundBy, [0, 0, 0])
    let shoulders: [Float] = (0..<3).map { before.values[$0 * 132 + 44] }
    for (x, should) in zip(shoulders.sorted(), [0.12, 0.32, 0.52] as [Float]) { XCTAssertEqual(x, should, accuracy: 1e-6) }
  }

  /// A person whom the last pictures showed is looked for at the same place of the camera picture when the zoom changes, but not handed on there.
  func testZoomMovesThePeopleAlong() throws {
    models.person = (300, 100, 340, 200)
    for _ in 0..<4 { _ = try play() }
    models.person = nil
    models.looked = []
    XCTAssertEqual(try play(crop: CropRegion(x: 0.25, y: 0.25, w: 0.5, h: 0.5)).count, 0)
    // Around 280, 20 to 360, 220.
    XCTAssertEqual(models.looked, [PicturePart(x: 190, y: -10, width: 260, height: 260)])
  }

  func testAnotherSceneForgetsEverybody() throws {
    models.person = (300, 100, 340, 200)
    for _ in 0..<4 { _ = try play() }
    models.person = nil
    models.looked = []
    XCTAssertEqual(try play(scene: SceneId(detection: 2, stream: 1, orientation: 1)).count, 0)
    XCTAssertTrue(models.looked.isEmpty)
  }

  func testTooSlowLeavesTheSkeletonsAlone() throws {
    models.detectorMs = 2000
    for _ in 0..<2 { _ = try play(baseMs: 100) }
    models.searched = []
    models.looked = []
    let found = try play(skeletons: 2, baseMs: 100)
    XCTAssertEqual(search.stats.every, 0)
    XCTAssertEqual(found.count, 2)
    XCTAssertNil(found.people)
    XCTAssertEqual(found.values[44], 0.12, accuracy: 1e-6)
    XCTAssertEqual(search.lastMs, 0)
    XCTAssertTrue(models.searched.isEmpty && models.looked.isEmpty)
    // A new try after 20 s.
    models.detectorMs = 10
    _ = try play(baseMs: 20, gap: 21_000)
    XCTAssertEqual(search.stats.every, 3)
    XCTAssertEqual(models.searched.count, 2)
  }

  func testAFailureLeavesTheSkeletonsAsTheyWere() {
    models.person = (500, 100, 540, 200)
    for crop in [false, true] {
      models.brokenDetector = !crop
      models.brokenCloseLook = crop
      let landmarks = PoseLandmarks()
      let pose = landmarks.addPose()!
      for i in 0..<PoseLandmarks.perPose { landmarks.set(pose: pose, landmark: i, x: 0.25, y: Float(i) / 100, z: 0, visibility: 0.9, presence: 1) }
      let fresh = PersonSearch(models: models) { [models] in models.now }
      let picture = PixelView(data: UnsafeRawPointer(pixels), width: 640, height: 360, rowBytes: 640 * 4)
      XCTAssertThrowsError(try fresh.run(picture, crop: .full, scene: scene, landmarks: landmarks, baseMs: 20))
      XCTAssertEqual(landmarks.count, 1)
      XCTAssertNil(landmarks.people)
      XCTAssertEqual(landmarks.values[32 * 4 + 1], 0.32)
    }
  }

  // MARK: nt_cut

  private func cut(_ source: [UInt8], _ width: Int, _ height: Int, _ part: PicturePart, _ size: Int, padding: Int = 0) -> [[UInt8]] {
    let row = size * 4 + padding
    var out = [UInt8](repeating: 7, count: row * size)
    XCTAssertEqual(
      nt_cut(
        source, Int32(width), Int32(height), Int32(source.count / height), part.x, part.y, part.width, part.height, &out, Int32(size), Int32(size), Int32(row)), 1)
    for y in 0..<size { XCTAssertEqual(Array(out[(y * row + size * 4)..<((y + 1) * row)]), [UInt8](repeating: 7, count: padding)) }
    return (0..<size * size).map { i in Array(out[(i / size * row + i % size * 4)..<(i / size * row + i % size * 4 + 4)]) }
  }

  func testCutKeepsPlacesAndColours() {
    // 4 x 2 pixels with 8 bytes after every row: blue = column, green = row, red = 200.
    var source: [UInt8] = []
    for y in 0..<2 {
      for x in 0..<4 { source += [UInt8(x * 10), UInt8(y * 50), 200, 9] }
      source += [UInt8](repeating: 0xEE, count: 8)
    }
    // Pixel for pixel.
    XCTAssertEqual(cut(source, 4, 2, PicturePart(x: 1, y: 0, width: 2, height: 2), 2), [[10, 0, 200, 255], [20, 0, 200, 255], [10, 50, 200, 255], [20, 50, 200, 255]])
    // Black above and at the left; the rows of the target have padding.
    XCTAssertEqual(
      cut(source, 4, 2, PicturePart(x: -1, y: -1, width: 2, height: 2), 2, padding: 12), [[0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 200, 255]])
    // Completely outside.
    XCTAssertEqual(cut(source, 4, 2, PicturePart(x: 50, y: 0, width: 2, height: 2), 1), [[0, 0, 0, 255]])
    // The mean of everything.
    XCTAssertEqual(cut(source, 4, 2, PicturePart(x: 0, y: 0, width: 4, height: 2), 1), [[15, 25, 200, 255]])
  }

  func testCutRefusesNonsense() {
    var out = [UInt8](repeating: 0, count: 16)
    let source = [UInt8](repeating: 0, count: 16)
    XCTAssertEqual(nt_cut(source, 2, 2, 7, 0, 0, 2, 2, &out, 2, 2, 8), 0)
    XCTAssertEqual(nt_cut(source, 2, 2, 8, .nan, 0, 2, 2, &out, 2, 2, 8), 0)
    XCTAssertEqual(nt_cut(source, 2, 2, 8, 0, 0, 0, 2, &out, 2, 2, 8), 0)
    XCTAssertEqual(nt_cut(nil, 2, 2, 8, 0, 0, 2, 2, &out, 2, 2, 8), 0)
  }

  // MARK: Loading

  func testLoadedOnceAfterTheFirstPictures() {
    var loading = FinderLoading()
    XCTAssertEqual((0..<8).map { _ in loading.isDue() }, [false, false, false, false, true, false, false, false])
    loading.failed(inBackground: false, onGpu: false)
    XCTAssertFalse((0..<50).contains { _ in loading.isDue() })
    XCTAssertFalse(loading.cpuOnly)
  }

  func testAFinderThatBreaksOnTheGPUIsLoadedOnceMoreForTheCPU() {
    var loading = FinderLoading()
    var onGpu = true
    var loads: [Bool] = []
    for _ in 0..<100 where loading.isDue() {
      onGpu = !loading.cpuOnly
      loads.append(onGpu)
      loading.failed(inBackground: false, onGpu: onGpu)
    }
    XCTAssertEqual(loads, [true, false])
  }

  func testTheCloserLookGoesToTheCPUWhenTheGPUFails() throws {
    var tried: [Bool] = []
    func make(_ useGpu: Bool, broken: Set<Bool>, inBackground: Bool = false) throws -> Bool {
      try onGpuOrCpu(useGpu, inBackground: { inBackground }) { onGpu in
        tried.append(onGpu)
        if broken.contains(onGpu) { throw Broken() }
        return onGpu
      }
    }
    XCTAssertTrue(try make(true, broken: []))
    XCTAssertFalse(try make(false, broken: []))
    XCTAssertFalse(try make(true, broken: [true]))
    XCTAssertThrowsError(try make(true, broken: [true], inBackground: true))
    XCTAssertThrowsError(try make(true, broken: [true, false]))
    XCTAssertEqual(tried, [true, false, true, false, true, true, false])
  }

  func testAFailureInTheBackgroundIsTriedAgainAFewTimes() {
    var loading = FinderLoading()
    var loads = 0
    for _ in 0..<100 where loading.isDue() {
      loads += 1
      loading.failed(inBackground: true, onGpu: true)
    }
    XCTAssertEqual(loads, 3)
  }

  func testACallThatNeverReturnsIsNoticed() throws {
    let watch = HangWatch()
    let (a, b) = (NSObject(), NSObject())
    XCTAssertFalse(watch.isStuck(nowMs: 1e9))
    try watch.during(a, nowMs: 1000) {
      XCTAssertFalse(watch.isStuck(nowMs: 5900))
      XCTAssertTrue(watch.isStuck(nowMs: 6100))
      XCTAssertThrowsError(try watch.during(b, nowMs: 6000) { throw Broken() })
      XCTAssertTrue(watch.isStuck(nowMs: 6100))
    }
    XCTAssertFalse(watch.isStuck(nowMs: 1e9))
  }
}
