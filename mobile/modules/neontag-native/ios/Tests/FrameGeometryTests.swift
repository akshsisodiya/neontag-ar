import XCTest
@testable import NeonTagLogic

final class FrameGeometryTests: XCTestCase {
  private func geometry(_ x: Double, _ y: Double, _ w: Double, _ h: Double, max: Int = 640) -> CropGeometry {
    CropGeometry(crop: CropRegion(x: x, y: y, w: w, h: h), frameWidth: 1280, frameHeight: 720, maxSize: max)!
  }

  func testFullFrameIsScaledDownToTheLongestSide() {
    let g = geometry(0, 0, 1, 1)
    XCTAssertEqual([g.left, g.top, g.sourceWidth, g.sourceHeight, g.width, g.height], [0, 0, 1280, 720, 640, 360])
    // Exactly the full frame, so JS skips the mapping.
    XCTAssertEqual(g.crop, .full)
  }

  func testUprightFrame() {
    let g = CropGeometry(crop: .full, frameWidth: 720, frameHeight: 1280, maxSize: 640)!
    XCTAssertEqual([g.width, g.height], [360, 640])
  }

  func testScopeCropIsNeverEnlarged() {
    let g = geometry(0.375, 0.375, 0.25, 0.25)
    XCTAssertEqual([g.left, g.top, g.sourceWidth, g.sourceHeight, g.width, g.height], [480, 270, 320, 180, 320, 180])
    XCTAssertEqual(g.crop, CropRegion(x: 0.375, y: 0.375, w: 0.25, h: 0.25))
  }

  func testReportedCropIsWhatWasReallyRead() {
    let g = geometry(1.0 / 3, 1.0 / 3, 1.0 / 3, 1.0 / 3)
    XCTAssertEqual([g.left, g.sourceWidth], [427, 426])
    XCTAssertEqual(g.crop.x, 427.0 / 1280)
    XCTAssertEqual(g.crop.w, 426.0 / 1280)
  }

  func testAlwaysInsideTheFrame() {
    for (x, w) in [(0.9, 0.5), (1.0, 0.0), (-1.0, 0.5), (0.0, 7.0), (0.99999, 0.00001), (Double.nan, 0.5), (0, .infinity)] {
      let g = geometry(x, x, w, w)
      XCTAssertGreaterThanOrEqual(g.left, 0)
      XCTAssertGreaterThanOrEqual(g.sourceWidth, 1)
      XCTAssertLessThanOrEqual(g.left + g.sourceWidth, 1280)
      XCTAssertGreaterThanOrEqual(g.sourceHeight, 1)
      XCTAssertLessThanOrEqual(g.top + g.sourceHeight, 720)
      XCTAssertGreaterThanOrEqual(min(g.width, g.height), 1)
    }
  }

  func testNoPictureNoGeometry() {
    XCTAssertNil(CropGeometry(crop: .full, frameWidth: 0, frameHeight: 720, maxSize: 640))
  }

  func testCaptureTime() {
    XCTAssertEqual(captureTime(stampMs: 5000, nowMs: 5020), 5000)
    XCTAssertEqual(captureTime(stampMs: 5021, nowMs: 5020), 5020)
    XCTAssertEqual(captureTime(stampMs: 100, nowMs: 5020), 5020)
    XCTAssertEqual(captureTime(stampMs: .nan, nowMs: 5020), 5020)
  }
}
