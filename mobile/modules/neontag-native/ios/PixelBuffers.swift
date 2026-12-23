import Accelerate
import CoreVideo
import Foundation

struct PixelBufferError: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

/// BGRA pictures for the detector. Used from the detector queue only.
enum PixelBuffers {
  static func make(width: Int, height: Int) throws -> CVPixelBuffer {
    let attributes = [kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()] as CFDictionary
    var buffer: CVPixelBuffer?
    let status = CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attributes, &buffer)
    guard status == kCVReturnSuccess, let buffer else { throw PixelBufferError("no memory for a \(width)x\(height) picture (\(status))") }
    return buffer
  }

  /// The empty picture of the web app: every channel 128.
  static func grey(width: Int, height: Int) throws -> CVPixelBuffer {
    let buffer = try make(width: width, height: height)
    try withPixels(of: buffer, readOnly: false) { base, rowBytes in
      _ = memset(base, 128, rowBytes * height)
    }
    return buffer
  }

  /// Gives access to the first pixel and the row length.
  static func withPixels<T>(
    of buffer: CVPixelBuffer, readOnly: Bool, _ body: (UnsafeMutableRawPointer, Int) throws -> T
  ) throws -> T {
    let flags: CVPixelBufferLockFlags = readOnly ? .readOnly : []
    let status = CVPixelBufferLockBaseAddress(buffer, flags)
    guard status == kCVReturnSuccess else { throw PixelBufferError("the picture cannot be read (\(status))") }
    defer { CVPixelBufferUnlockBaseAddress(buffer, flags) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { throw PixelBufferError("the picture has no pixels") }
    return try body(base, CVPixelBufferGetBytesPerRow(buffer))
  }
}

/// Cuts the analysed region out of a camera frame and scales it down. The output picture is reused: the detector is done
/// with it when its synchronous call returns.
final class FrameScaler {
  private var output: CVPixelBuffer?
  private var outputSize = (width: 0, height: 0)
  /// Working memory of vImage for `scratchFor`, so that it does not allocate for every frame.
  private var scratch: UnsafeMutableRawPointer?
  private var scratchFor: [Int] = []

  deinit { scratch?.deallocate() }

  func scale(_ frame: CVPixelBuffer, _ geometry: CropGeometry) throws -> CVPixelBuffer {
    let target: CVPixelBuffer
    if let output, outputSize == (geometry.width, geometry.height) {
      target = output
    } else {
      target = try PixelBuffers.make(width: geometry.width, height: geometry.height)
      output = target
      outputSize = (geometry.width, geometry.height)
    }
    try PixelBuffers.withPixels(of: frame, readOnly: true) { from, fromRow in
      try PixelBuffers.withPixels(of: target, readOnly: false) { to, toRow in
        let first = from + geometry.top * fromRow + geometry.left * 4
        if geometry.width == geometry.sourceWidth && geometry.height == geometry.sourceHeight {
          for y in 0..<geometry.height { memcpy(to + y * toRow, first + y * fromRow, geometry.width * 4) }
          return
        }
        var source = vImage_Buffer(
          data: first, height: vImagePixelCount(geometry.sourceHeight), width: vImagePixelCount(geometry.sourceWidth), rowBytes: fromRow)
        var destination = vImage_Buffer(
          data: to, height: vImagePixelCount(geometry.height), width: vImagePixelCount(geometry.width), rowBytes: toRow)
        // The channel order does not matter for scaling.
        let sizes = [geometry.sourceWidth, geometry.sourceHeight, geometry.width, geometry.height, fromRow, toRow]
        if sizes != scratchFor {
          scratch?.deallocate()
          scratch = nil
          let bytes = vImageScale_ARGB8888(&source, &destination, nil, vImage_Flags(kvImageGetTempBufferSize))
          if bytes > 0 { scratch = .allocate(byteCount: bytes, alignment: 64) }
          scratchFor = sizes
        }
        let status = vImageScale_ARGB8888(&source, &destination, scratch, vImage_Flags(kvImageNoFlags))
        guard status == kvImageNoError else { throw PixelBufferError("the picture cannot be scaled (\(status))") }
      }
    }
    return target
  }
}
