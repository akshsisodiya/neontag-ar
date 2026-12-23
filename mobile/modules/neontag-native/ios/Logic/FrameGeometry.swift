import Foundation

/// Region of the upright camera frame, normalized to 0..1.
struct CropRegion: Equatable {
  var x: Double
  var y: Double
  var w: Double
  var h: Double

  static let full = CropRegion(x: 0, y: 0, w: 1, h: 1)
}

/// Which camera pixels are analysed and how large the detector input is: cropGeometry() of client/src/ar/frameMath.ts
/// on whole source pixels, because the scaler reads memory and cannot start between two pixels.
struct CropGeometry: Equatable {
  /// Source rectangle in the camera frame, px.
  let left: Int
  let top: Int
  let sourceWidth: Int
  let sourceHeight: Int
  /// Detector input, px.
  let width: Int
  let height: Int
  /// What the source rectangle really covers. Results carry this one, so rounding never moves the landmarks.
  let crop: CropRegion

  /// nil without a picture.
  init?(crop: CropRegion, frameWidth: Int, frameHeight: Int, maxSize: Int) {
    guard frameWidth > 0, frameHeight > 0 else { return nil }
    let (x0, x1) = Self.span(crop.x, crop.w, frameWidth)
    let (y0, y1) = Self.span(crop.y, crop.h, frameHeight)
    left = x0
    top = y0
    sourceWidth = x1 - x0
    sourceHeight = y1 - y0
    let limit = Double(maxSize > 0 ? maxSize : 640)
    let scale = min(1, limit / Double(max(sourceWidth, sourceHeight)))
    width = max(1, Int((Double(sourceWidth) * scale).rounded()))
    height = max(1, Int((Double(sourceHeight) * scale).rounded()))
    self.crop = CropRegion(
      x: Double(x0) / Double(frameWidth), y: Double(y0) / Double(frameHeight),
      w: Double(sourceWidth) / Double(frameWidth), h: Double(sourceHeight) / Double(frameHeight))
  }

  /// At least one pixel, always inside the frame. A value that is not a number selects the whole side.
  private static func span(_ start: Double, _ length: Double, _ size: Int) -> (Int, Int) {
    guard start.isFinite, length.isFinite else { return (0, size) }
    let total = Double(size)
    let from = min(max((start * total).rounded(), 0), total - 1)
    let to = min(max(((start + length) * total).rounded(), from + 1), total)
    return (Int(from), Int(to))
  }
}

/// What MediaPipe's tracking state refers to. When it changes, tracking must be dropped before the next frame
/// (trackingResetNeeded in client/src/ar/poseEngine.ts).
struct TrackingContext: Equatable {
  let geometry: CropGeometry
  /// Changes with every startDetection, camera stream and rotation.
  let scene: SceneId
}

struct SceneId: Equatable {
  let detection: Int
  let stream: Int
  let orientation: Int
}

/// Time of a camera frame on the clock of nowMs(). The session records no sound, so its frames are stamped with the host
/// clock; a time stamp that cannot be right (missing, in the future, too old) is replaced by the time of arrival.
func captureTime(stampMs: Double, nowMs: Double) -> Double {
  stampMs.isFinite && stampMs <= nowMs && nowMs - stampMs < 1000 ? stampMs : nowMs
}
