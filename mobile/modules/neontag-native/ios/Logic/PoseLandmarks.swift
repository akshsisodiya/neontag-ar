import Foundation
#if SWIFT_PACKAGE
import NeonTagFrame
#endif

/// Landmarks of one result, packed as nt_write_frame() wants them: 33 x (x, y, z, v) per person. Reused for every frame.
final class PoseLandmarks {
  static let perPose = Int(NT_NUM_LANDMARKS)
  static let maxPoses = Int(NT_MAX_POSES)
  private static let floatsPerPose = perPose * 4

  let values: UnsafeMutablePointer<Float>
  private(set) var count = 0

  init() {
    values = .allocate(capacity: Self.maxPoses * Self.floatsPerPose)
    values.initialize(repeating: 0, count: Self.maxPoses * Self.floatsPerPose)
  }

  deinit { values.deallocate() }

  func removeAll() { count = 0 }

  /// Room for one more person, to be filled with set(); nil when full.
  func addPose() -> Int? {
    guard count < Self.maxPoses else { return nil }
    count += 1
    return count - 1
  }

  /// toLandmark() of client/src/ar/frameMath.ts: v = min(visibility, presence), a missing score counts as 1.
  func set(pose: Int, landmark: Int, x: Float, y: Float, z: Float, visibility: Float?, presence: Float?) {
    let p = values + pose * Self.floatsPerPose + landmark * 4
    p[0] = x
    p[1] = y
    p[2] = z.isFinite ? z : 0
    p[3] = min(max(min(Self.score(visibility), Self.score(presence)), 0), 1)
  }

  private static func score(_ value: Float?) -> Float {
    guard let value, value.isFinite else { return 1 }
    return value
  }
}
