import NeonTagFrame
import XCTest
@testable import NeonTagLogic

/// The numbers themselves are compared with the web app in mobile/__tests__/nativeFrame.test.ts (same C++ code); here:
/// does Swift hand everything over in the right place?
final class FrameWriterTests: XCTestCase {
  private let info = FrameInfo(
    generation: 7, captureMs: 1234.5, width: 1280, height: 720, crop: CropRegion(x: 0.25, y: 0.125, w: 0.5, h: 0.75),
    inferenceMs: 12.25, delegate: .gpu)

  private func standingPerson(_ landmarks: PoseLandmarks) {
    let pose = landmarks.addPose()!
    for i in 0..<PoseLandmarks.perPose {
      landmarks.set(pose: pose, landmark: i, x: 0.5, y: 0.1, z: 0, visibility: 0.9, presence: 0.95)
    }
    let body: [(Int, Float, Float)] = [
      (11, 0.65, 0.25), (12, 0.35, 0.25), (23, 0.62, 0.6), (24, 0.38, 0.6), (25, 0.62, 0.8), (26, 0.38, 0.8),
      (27, 0.62, 0.95), (28, 0.38, 0.95),
    ]
    for (i, x, y) in body { landmarks.set(pose: pose, landmark: i, x: x, y: y, z: 0, visibility: 0.9, presence: 0.95) }
  }

  private func write(_ landmarks: PoseLandmarks, _ pixels: PixelView?, capacity: Int = FrameWriter.capacity) -> (Int, [Double], [Float]) {
    let target = UnsafeMutableRawPointer.allocate(byteCount: FrameWriter.capacity, alignment: 8)
    defer { target.deallocate() }
    let size = FrameWriter.write(info, landmarks: landmarks, pixels: pixels, to: target, capacity: capacity)
    guard size > 0 else { return (size, [], []) }
    let header = (0..<16).map { target.load(fromByteOffset: $0 * 8, as: Double.self) }
    // The last 72 bytes of a person are not floats, only carried as such.
    let floats = stride(from: 128, to: size, by: 4).map { target.load(fromByteOffset: $0, as: Float.self) }
    return (size, header, floats)
  }

  func testCapacityMatchesTheContract() {
    XCTAssertEqual(FrameWriter.capacity, 16 * 8 + 8 * ((33 * 4 + 1 + 56 + 1 + 5) * 4 + 72))
  }

  func testHeaderOfAnEmptyFrame() {
    let (size, header, _) = write(PoseLandmarks(), nil)
    XCTAssertEqual(size, 128)
    XCTAssertEqual(header, [3, 7, 1234.5, 1280, 720, 0.25, 0.125, 0.5, 0.75, 12.25, 1, -1, 0, 0, 0, 0])
  }

  func testThePersonFinderIsHandedOver() {
    let landmarks = PoseLandmarks()
    standingPerson(landmarks)
    var with = info
    with.finder = nt_finder_stats(every: 2, pose_ms: 30, detector_ms: 20, crop_ms: 10)
    landmarks.replace { _, people in
      people[0] = nt_person(found_by: Float(NT_FOUND_BOX), readable: 0, x: 0.5, y: 0.25, w: 0.125, h: 0.5)
      return 1
    }
    let target = UnsafeMutableRawPointer.allocate(byteCount: FrameWriter.capacity, alignment: 8)
    defer { target.deallocate() }
    XCTAssertGreaterThan(FrameWriter.write(with, landmarks: landmarks, pixels: nil, to: target, capacity: FrameWriter.capacity), 0)
    XCTAssertEqual((11..<16).map { target.load(fromByteOffset: $0 * 8, as: Double.self) }, [2, 30, 20, 10, 1])
    // Found by, then the box in the camera picture, of which the analysed one shows x .25 to .75 and y .125 to .875.
    XCTAssertEqual((190..<195).map { target.load(fromByteOffset: 128 + $0 * 4, as: Float.self) }, [2, 0.5, 0.3125, 0.0625, 0.375])
    landmarks.removeAll()
    XCTAssertNil(landmarks.people)
  }

  func testTooSmallBuffer() {
    XCTAssertEqual(write(PoseLandmarks(), nil, capacity: 127).0, 0)
  }

  func testEightPeopleFillTheBufferExactly() {
    let landmarks = PoseLandmarks()
    for _ in 0..<PoseLandmarks.maxPoses { XCTAssertNotNil(landmarks.addPose()) }
    XCTAssertNil(landmarks.addPose())
    XCTAssertEqual(write(landmarks, nil).0, FrameWriter.capacity)
  }

  /// Swapped colour channels or a wrong row length change the descriptor, so compare BGRA with padding against RGBA.
  func testPixelsAreReadAsPaddedBGRA() {
    let (width, height, row) = (160, 160, 160 * 4 + 64)
    var bgra = [UInt8](repeating: 0xEE, count: row * height)
    var rgba = [UInt8](repeating: 0, count: width * height * 4)
    for y in 0..<height {
      for x in 0..<width {
        let rgb: [UInt8] = y < 96 ? [220, 40, UInt8(x)] : [20, 60, 200]
        for c in 0..<3 {
          bgra[y * row + x * 4 + 2 - c] = rgb[c]
          rgba[(y * width + x) * 4 + c] = rgb[c]
        }
      }
    }
    let landmarks = PoseLandmarks()
    standingPerson(landmarks)
    let (_, header, floats) = bgra.withUnsafeBytes {
      write(landmarks, PixelView(data: $0.baseAddress!, width: width, height: height, rowBytes: row))
    }
    var expected = [Float](repeating: 0, count: Int(NT_DESCRIPTOR_LENGTH))
    var outfit = [UInt8](repeating: 0, count: Int(NT_OUTFIT_BYTES))
    var light: Float = 0
    let kind = rgba.withUnsafeBufferPointer { p -> Int32 in
      var image = nt_image(
        data: p.baseAddress!, width: Int32(width), height: Int32(height), row_stride: Int32(width * 4), pixel_stride: 4,
        red: 0, green: 1, blue: 2)
      XCTAssertEqual(nt_outfit(&image, landmarks.values, &outfit), 6)
      light = nt_light(&image, landmarks.values)
      return nt_descriptor(&image, landmarks.values, &expected)
    }
    XCTAssertEqual(kind, NT_DESCRIPTOR_FULL)
    XCTAssertEqual(header[15], 1)
    XCTAssertEqual(floats[132], 1)
    XCTAssertEqual(Array(floats[133..<189]), expected)
    XCTAssertEqual(floats[189], light)
    XCTAssertGreaterThan(light, 0)
    XCTAssertEqual(floats[195...].flatMap { withUnsafeBytes(of: $0.bitPattern) { Array($0) } }, outfit)
    XCTAssertGreaterThan(expected.reduce(0, +), 0)
  }

  func testLandmarkScores() {
    let landmarks = PoseLandmarks()
    let pose = landmarks.addPose()!
    let cases: [(Float?, Float?, Float)] = [
      (0.9, 0.4, 0.4), (0.3, 0.8, 0.3), (nil, 0.6, 0.6), (nil, nil, 1), (.nan, 0.5, 0.5), (1.5, 1.2, 1), (-0.2, 0.5, 0),
    ]
    for (i, c) in cases.enumerated() {
      landmarks.set(pose: pose, landmark: i, x: 0.1, y: 0.2, z: .infinity, visibility: c.0, presence: c.1)
      XCTAssertEqual(landmarks.values[i * 4 + 3], c.2, "case \(i)")
      XCTAssertEqual(landmarks.values[i * 4 + 2], 0)
    }
    XCTAssertEqual(landmarks.values[0], 0.1)
    XCTAssertEqual(landmarks.values[1], 0.2)
  }
}
