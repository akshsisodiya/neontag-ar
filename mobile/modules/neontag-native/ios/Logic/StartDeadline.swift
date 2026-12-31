/// Decides when the first camera picture is late. Only an uninterrupted stretch in the foreground counts: in the
/// background iOS sends no pictures and may suspend the app while a running timer goes on. Every method that returns a
/// ticket wants a timer for it; `isLate` tells whether that timer still means anything when it fires.
struct StartDeadline {
  private var ticket = 0
  private var waiting = false
  private var background = false
  private var repeated = false

  /// A camera start.
  mutating func begin() -> Int? {
    waiting = true
    repeated = false
    return renew()
  }

  /// The start is over, with or without a picture.
  mutating func end() {
    waiting = false
  }

  mutating func enterBackground() {
    background = true
  }

  mutating func enterForeground() -> Int? {
    background = false
    return renew()
  }

  /// The system gave the camera back: the full time again.
  mutating func renew() -> Int? {
    ticket += 1
    return waiting && !background ? ticket : nil
  }

  /// The first time a start is late: open the camera once more, with the full time again. nil the second time: give up.
  mutating func again() -> Int? {
    guard !repeated else { return nil }
    repeated = true
    return renew()
  }

  func isLate(_ ticket: Int) -> Bool {
    waiting && !background && ticket == self.ticket
  }
}
