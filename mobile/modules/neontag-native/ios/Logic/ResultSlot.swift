import Foundation

/// Hands results from the detector queue to the JS thread: only the newest one is kept, and JS is signalled once until it
/// has read (contract of onFrameReady / readFrame). The buffers are reused; nothing is allocated per frame.
final class ResultSlot {
  private let capacity: Int
  private let signal: () -> Void
  private let lock = NSLock()
  private var front: UnsafeMutableRawPointer
  private var back: UnsafeMutableRawPointer
  private var size = 0
  private var signalled = false

  init(capacity: Int, signal: @escaping () -> Void) {
    self.capacity = capacity
    self.signal = signal
    front = .allocate(byteCount: capacity, alignment: 8)
    back = .allocate(byteCount: capacity, alignment: 8)
  }

  deinit {
    front.deallocate()
    back.deallocate()
  }

  /// Detector queue only: `write` fills the buffer (pointer, capacity) and returns the byte count (0 = drop this result).
  func publish(_ write: (UnsafeMutableRawPointer, Int) -> Int) {
    let count = write(back, capacity)
    guard count > 0 else { return }
    lock.lock()
    swap(&front, &back)
    size = count
    let send = !signalled
    signalled = true
    lock.unlock()
    if send { signal() }
  }

  /// JS thread: copies the unread result into `target`; 0 when there is none or it does not fit.
  func read(into target: UnsafeMutableRawPointer, capacity: Int) -> Int {
    lock.lock()
    defer { lock.unlock() }
    signalled = false
    let count = size
    size = 0
    guard count > 0, count <= capacity else { return 0 }
    target.copyMemory(from: front, byteCount: count)
    return count
  }

  /// Forgets an unread result (detection stopped or restarted).
  func clear() {
    lock.lock()
    size = 0
    signalled = false
    lock.unlock()
  }
}
