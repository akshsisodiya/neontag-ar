import XCTest

@testable import NeonTagLogic

/// The same cases as MotionSamplesTest.kt.
final class MotionSamplesTests: XCTestCase {
  private func fetch(_ s: MotionSamples, values: Int = 100, angle: Int = 90) -> [Double] {
    var buffer = [Double](repeating: -7, count: values)
    let bytes = buffer.withUnsafeMutableBytes { s.move(to: $0.baseAddress!, capacity: $0.count, screenAngle: angle) }
    return Array(buffer.prefix(bytes / 8))
  }

  private func times(_ read: [Double]) -> [Double] { (0..<Int(read[1])).map { read[3 + $0 * 6 + 1] } }

  private func add(_ s: MotionSamples, at time: Double) { s.add(.relative, timeMs: time, x: 0, y: 0, z: 0, w: 1) }

  func testWritesHeaderAndReadingsOnce() {
    let s = MotionSamples()
    s.add(.relative, timeMs: 10.5, x: 0.1, y: 0.2, z: 0.3, w: 0.9)
    s.add(.absolute, timeMs: 11.5, x: -0.1, y: -0.2, z: -0.3, w: -0.9)
    XCTAssertEqual(fetch(s, angle: 270), [1, 2, 270, 0, 10.5, 0.1, 0.2, 0.3, 0.9, 1, 11.5, -0.1, -0.2, -0.3, -0.9])
    XCTAssertEqual(fetch(s), [1, 0, 90])
  }

  func testAFullBufferDropsTheOldest() {
    let s = MotionSamples(capacity: 3)
    for i in 1...5 { add(s, at: Double(i)) }
    XCTAssertEqual(times(fetch(s)), [3, 4, 5])
    add(s, at: 6)
    XCTAssertEqual(times(fetch(s)), [6])
  }

  func testASmallTargetGetsTheRestLater() {
    let s = MotionSamples()
    for i in 1...3 { add(s, at: Double(i)) }
    XCTAssertEqual(times(fetch(s, values: 3 + 2 * 6 + 5)), [1, 2])
    XCTAssertEqual(times(fetch(s)), [3])
    XCTAssertEqual(fetch(s, values: 2), [])
  }

  func testClearForgetsAndBrokenValuesAreLeftOut() {
    let s = MotionSamples()
    add(s, at: 1)
    s.clear()
    add(s, at: .nan)
    s.add(.relative, timeMs: 2, x: .infinity, y: 0, z: 0, w: 1)
    XCTAssertEqual(fetch(s)[1], 0)
  }

  func testScreenAngleCountsLikeABrowser() {
    XCTAssertEqual((0...5).map { screenAngle(interfaceOrientation: $0) }, [nil, 0, 180, 90, 270, nil])
  }
}
