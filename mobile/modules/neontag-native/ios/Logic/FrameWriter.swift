import Foundation
#if SWIFT_PACKAGE
import NeonTagFrame
#endif

/// Everything about one analysed frame except landmarks and pixels.
struct FrameInfo {
  var generation: Int
  var captureMs: Double
  /// Upright camera frame, px.
  var width: Int
  var height: Int
  var crop: CropRegion
  var inferenceMs: Double
  var delegate: PoseDelegate
  /// nil while the person finder is not loaded.
  var finder: nt_finder_stats?
}

/// The picture the detector analysed, as BGRA pixels in memory.
struct PixelView {
  let data: UnsafeRawPointer
  let width: Int
  let height: Int
  let rowBytes: Int
}

/// Swift side of cpp/neontag_frame.h.
enum FrameWriter {
  /// NT_FRAME_CAPACITY; Swift does not import that macro.
  static let capacity =
    Int(NT_HEADER_VALUES) * 8 + Int(NT_MAX_POSES)
    * ((Int(NT_NUM_LANDMARKS) * 4 + 1 + Int(NT_DESCRIPTOR_LENGTH) + 1 + 5) * 4 + Int(NT_OUTFIT_BYTES))

  /// Writes the frame with the outfit descriptors computed from `pixels`; returns the byte count, 0 when it does not fit.
  static func write(
    _ info: FrameInfo, landmarks: PoseLandmarks, pixels: PixelView?, to target: UnsafeMutableRawPointer, capacity: Int
  ) -> Int {
    var header = nt_frame_header(
      generation: Double(info.generation), capture_ms: info.captureMs, width: Double(info.width), height: Double(info.height),
      crop_x: info.crop.x, crop_y: info.crop.y, crop_w: info.crop.w, crop_h: info.crop.h, inference_ms: info.inferenceMs,
      delegate: info.delegate == .gpu ? 1 : 0, finder_every: info.finder?.every ?? -1, finder_pose_ms: info.finder?.pose_ms ?? 0,
      finder_detector_ms: info.finder?.detector_ms ?? 0, finder_crop_ms: info.finder?.crop_ms ?? 0)
    let bytes = target.assumingMemoryBound(to: UInt8.self)
    let count = Int32(landmarks.count)
    guard let pixels else { return Int(nt_write_frame(bytes, capacity, &header, landmarks.values, count, landmarks.people, nil)) }
    var image = nt_image(
      data: pixels.data.assumingMemoryBound(to: UInt8.self), width: Int32(pixels.width), height: Int32(pixels.height),
      row_stride: Int32(pixels.rowBytes), pixel_stride: 4, red: 2, green: 1, blue: 0)
    return Int(nt_write_frame(bytes, capacity, &header, landmarks.values, count, landmarks.people, &image))
  }
}
