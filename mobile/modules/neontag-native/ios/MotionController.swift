import CoreMotion
import UIKit

/// The phone's rotation (docs/design/native-app.md, "Motion contract"). iOS asks the player nothing for this sensor. No compass yet: only
/// readings with any zero for the turn. Methods are called on the JS thread.
@objc(NTMotionController)
public final class MotionController: NSObject {
  /// Apple wants one CMMotionManager per app.
  @objc public static let shared = MotionController()
  private static let interval = 1.0 / 50
  private static let orientationPollInterval = 0.25

  private let manager = CMMotionManager()
  private let samples = MotionSamples()
  private let queue: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "NeonTagMotion"
    queue.maxConcurrentOperationCount = 1
    return queue
  }()
  private let lock = NSLock()
  /// Rises with every start and stop: a reading that is still on its way after a stop belongs to nobody.
  private var run = 0
  private var running = false
  /// The app is landscape only; 90 until the first look.
  private var angle = 90
  /// Main thread only.
  private var orientationTimer: Timer?

  override private init() {
    super.init()
    DispatchQueue.main.async { [self] in checkOrientation() }
  }

  @objc public func start() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if running { return true }
    guard manager.isDeviceMotionAvailable else { return false }
    running = true
    run += 1
    let current = run
    samples.clear()
    manager.deviceMotionUpdateInterval = Self.interval
    manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: queue) { [weak self] motion, _ in
      guard let self, let motion else { return }
      self.take(motion, of: current)
    }
    DispatchQueue.main.async { [self] in updateTimer() }
    return true
  }

  @objc public func stop() {
    lock.lock()
    defer { lock.unlock() }
    guard running else { return }
    running = false
    run += 1
    manager.stopDeviceMotionUpdates()
    samples.clear()
    DispatchQueue.main.async { [self] in updateTimer() }
  }

  @objc(readSamplesInto:capacity:)
  public func readSamples(into target: UnsafeMutableRawPointer, capacity: Int) -> Int {
    lock.lock()
    let angle = self.angle
    lock.unlock()
    return samples.move(to: target, capacity: capacity, screenAngle: angle)
  }

  private func take(_ motion: CMDeviceMotion, of current: Int) {
    let q = motion.attitude.quaternion
    // Seconds since the phone started, without sleep: the clock of hostTimeMs().
    let at = captureTime(stampMs: motion.timestamp * 1000, nowMs: hostTimeMs())
    lock.lock()
    defer { lock.unlock() }
    guard current == run else { return }
    samples.add(.relative, timeMs: at, x: q.x, y: q.y, z: q.z, w: q.w)
  }

  // MARK: Screen angle (main thread)

  /// iOS tells nothing when the phone turns from one landscape direction to the other (same size), hence the timer.
  @MainActor private func updateTimer() {
    lock.lock()
    let wanted = running
    lock.unlock()
    if !wanted {
      orientationTimer?.invalidate()
      orientationTimer = nil
    } else if orientationTimer == nil {
      let timer = Timer(timeInterval: Self.orientationPollInterval, target: self, selector: #selector(checkOrientation), userInfo: nil, repeats: true)
      RunLoop.main.add(timer, forMode: .common)
      orientationTimer = timer
      checkOrientation()
    }
  }

  @MainActor @objc private func checkOrientation() {
    guard let raw = displayInterfaceOrientation()?.rawValue, let now = screenAngle(interfaceOrientation: raw) else { return }
    lock.lock()
    angle = now
    lock.unlock()
  }
}
