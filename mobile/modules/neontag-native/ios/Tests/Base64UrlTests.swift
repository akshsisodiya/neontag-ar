import XCTest
@testable import NeonTagLogic

final class Base64UrlTests: XCTestCase {
  func testIsSafeInAnAddress() {
    XCTAssertEqual(base64Url(Data([0xfb, 0xff, 0xfe])), "-__-")
    XCTAssertEqual(base64Url(Data([0xff])), "_w")
    XCTAssertEqual(base64Url(Data(repeating: 0, count: 32)).count, 43)
  }
}
