import XCTest
@testable import NeonTagLogic

final class StartDeadlineTests: XCTestCase {
  func testLateWhenNothingHappens() throws {
    var deadline = StartDeadline()
    let ticket = try XCTUnwrap(deadline.begin())
    XCTAssertTrue(deadline.isLate(ticket))
  }

  func testAStartThatEndedOrWasReplacedIsNotLate() throws {
    var deadline = StartDeadline()
    let first = try XCTUnwrap(deadline.begin())
    let second = try XCTUnwrap(deadline.begin())
    XCTAssertFalse(deadline.isLate(first))
    XCTAssertTrue(deadline.isLate(second))
    deadline.end()
    XCTAssertFalse(deadline.isLate(second))
    XCTAssertNil(deadline.enterForeground())
  }

  func testALateStartIsRepeatedOnce() throws {
    var deadline = StartDeadline()
    let first = try XCTUnwrap(deadline.begin())
    let second = try XCTUnwrap(deadline.again())
    XCTAssertFalse(deadline.isLate(first))
    XCTAssertTrue(deadline.isLate(second))
    XCTAssertNil(deadline.again())
    _ = deadline.begin()
    XCTAssertNotNil(deadline.again())
  }

  func testTheBackgroundDoesNotCount() throws {
    var deadline = StartDeadline()
    let before = try XCTUnwrap(deadline.begin())
    deadline.enterBackground()
    XCTAssertFalse(deadline.isLate(before))
    XCTAssertNil(deadline.renew())
    let after = try XCTUnwrap(deadline.enterForeground())
    // The timer from before may fire only now.
    XCTAssertFalse(deadline.isLate(before))
    XCTAssertTrue(deadline.isLate(after))
  }

  func testAStartInTheBackgroundWaitsForTheForeground() {
    var deadline = StartDeadline()
    deadline.enterBackground()
    XCTAssertNil(deadline.begin())
    XCTAssertNotNil(deadline.enterForeground())
  }
}
