import Foundation
import XCTest
@testable import NeonTagLogic

final class ResultSlotTests: XCTestCase {
  private var signals = 0
  private lazy var slot = ResultSlot(capacity: 8) { [unowned self] in signals += 1 }

  private func publish(_ value: UInt64) {
    slot.publish { target, _ in
      target.storeBytes(of: value, as: UInt64.self)
      return 8
    }
  }

  private func read(capacity: Int = 8) -> UInt64? {
    var value: UInt64 = 0
    let size = withUnsafeMutableBytes(of: &value) { slot.read(into: $0.baseAddress!, capacity: capacity) }
    return size == 0 ? nil : value
  }

  func testOnlyTheNewestResultAndOneSignal() {
    publish(1)
    publish(2)
    XCTAssertEqual(signals, 1)
    XCTAssertEqual(read(), 2)
    XCTAssertNil(read())
    publish(3)
    XCTAssertEqual(signals, 2)
    XCTAssertEqual(read(), 3)
  }

  func testNothingWrittenNothingSignalled() {
    slot.publish { _, _ in 0 }
    XCTAssertEqual(signals, 0)
    XCTAssertNil(read())
  }

  func testTooSmallTarget() {
    publish(1)
    XCTAssertNil(read(capacity: 4))
    publish(2)
    XCTAssertEqual(signals, 2)
  }

  func testClearForgetsTheResultAndAllowsTheNextSignal() {
    publish(1)
    slot.clear()
    XCTAssertNil(read())
    publish(2)
    XCTAssertEqual(signals, 2)
  }

  func testReaderNeverSeesATornResult() {
    let slot = ResultSlot(capacity: 4096) {}
    let done = expectation(description: "writer")
    DispatchQueue.global().async {
      for i in 0..<20_000 {
        slot.publish { target, size in
          memset(target, Int32(i & 0xFF), size)
          return size
        }
      }
      done.fulfill()
    }
    var bytes = [UInt8](repeating: 0, count: 4096)
    for _ in 0..<20_000 {
      let size = bytes.withUnsafeMutableBytes { slot.read(into: $0.baseAddress!, capacity: 4096) }
      if size > 0 { XCTAssertTrue(bytes.allSatisfy { $0 == bytes[0] }) }
    }
    wait(for: [done], timeout: 30)
  }
}
