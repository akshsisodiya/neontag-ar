import Foundation

/// The newest readings until JS fetches them, in the layout of src/specs/NativeNeonTagMotion.ts. Counterpart: MotionSamples.kt.
final class MotionSamples {
  enum Kind: Double {
    /// Any zero for the turn.
    case relative = 0
    /// North is the zero.
    case absolute = 1
  }

  static let layoutVersion = 1.0
  static let headerValues = 3
  static let sampleValues = 6

  private let capacity: Int
  private let lock = NSLock()
  private var values: [Double]
  private var first = 0
  private var count = 0

  init(capacity: Int = 128) {
    self.capacity = capacity
    values = [Double](repeating: 0, count: capacity * Self.sampleValues)
  }

  /// Called by the sensor queue. A full buffer drops its oldest reading. Broken values are left out.
  func add(_ kind: Kind, timeMs: Double, x: Double, y: Double, z: Double, w: Double) {
    guard (timeMs + x + y + z + w).isFinite else { return }
    lock.lock()
    defer { lock.unlock() }
    if count == capacity {
      first = (first + 1) % capacity
      count -= 1
    }
    let at = (first + count) % capacity * Self.sampleValues
    values[at] = kind.rawValue
    values[at + 1] = timeMs
    values[at + 2] = x
    values[at + 3] = y
    values[at + 4] = z
    values[at + 5] = w
    count += 1
  }

  func clear() {
    lock.lock()
    defer { lock.unlock() }
    count = 0
  }

  /// Moves out as many readings as fit into `target`; the rest stays for the next call. Returns the bytes written.
  func move(to target: UnsafeMutableRawPointer, capacity bytes: Int, screenAngle: Int) -> Int {
    let size = MemoryLayout<Double>.size
    let room = bytes / size - Self.headerValues
    guard room >= 0 else { return 0 }
    lock.lock()
    defer { lock.unlock() }
    let moved = min(count, room / Self.sampleValues)
    var offset = 0
    func put(_ value: Double) {
      target.storeBytes(of: value, toByteOffset: offset, as: Double.self)
      offset += size
    }
    put(Self.layoutVersion)
    put(Double(moved))
    put(Double(screenAngle))
    for _ in 0..<moved {
      let at = first * Self.sampleValues
      for k in 0..<Self.sampleValues { put(values[at + k]) }
      first = (first + 1) % capacity
    }
    count -= moved
    return offset
  }
}

/// `screen.orientation.angle` for a raw value of UIInterfaceOrientation; nil while iOS does not know it. The names of iOS say where the home
/// button is: landscapeRight (3) is the phone turned to the left, which browsers call 90.
func screenAngle(interfaceOrientation raw: Int) -> Int? {
  switch raw {
  case 1: return 0
  case 2: return 180
  case 3: return 90
  case 4: return 270
  default: return nil
  }
}
