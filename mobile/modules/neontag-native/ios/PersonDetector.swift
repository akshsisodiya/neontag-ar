import CoreVideo
import Foundation
import MediaPipeTasksVision

/// MediaPipe's ObjectDetector and a second PoseLandmarker for the closer look, both for single pictures. Made on any queue, used from one.
final class MediaPipeFinder: FinderModels {
  private let detector: ObjectDetector
  private let closeLook: PoseLandmarker
  /// The closer look uses the GPU.
  let onGpu: Bool
  /// Inputs of the two models, reused: their synchronous calls are done with them when they return.
  private let tile: CVPixelBuffer
  private let crop: CVPixelBuffer

  /// `useGpu`: what works for the pose model itself; there may be no room on the GPU for a second one, then it is made on the CPU. Runs both
  /// models once: that shows a broken one, and the first run is a slow one.
  init(detectorPath: String, posePath: String, useGpu: Bool, inBackground: () -> Bool) throws {
    // Constants of their own, not the properties: a closure may not use `self` before every property has its value.
    let tile = try PixelBuffers.grey(width: Int(NT_TILE_SIZE), height: Int(NT_TILE_SIZE))
    let crop = try PixelBuffers.grey(width: Int(NT_CROP_SIZE), height: Int(NT_CROP_SIZE))

    let people = ObjectDetectorOptions()
    people.baseOptions.modelAssetPath = detectorPath
    // On the CPU always: the model is made of whole numbers, and the GPU is busy with the pose model and the game.
    people.baseOptions.delegate = .CPU
    people.runningMode = .image
    people.scoreThreshold = Float(NT_FINDER_MIN_SCORE)
    people.maxResults = Int(NT_FINDER_MAX_BOXES)
    people.categoryAllowlist = ["person"]
    let detector = try ObjectDetector(options: people)

    // MediaPipe returns autoreleased objects.
    try autoreleasepool { _ = try detector.detect(image: try MPImage(pixelBuffer: tile)) }
    (closeLook, onGpu) = try onGpuOrCpu(useGpu, inBackground: inBackground) { (try MediaPipeFinder.makeCloseLook(posePath, onGpu: $0, empty: crop), $0) }
    self.tile = tile
    self.crop = crop
    self.detector = detector
  }

  private static func makeCloseLook(_ posePath: String, onGpu: Bool, empty: CVPixelBuffer) throws -> PoseLandmarker {
    let pose = PoseLandmarkerOptions()
    pose.baseOptions.modelAssetPath = posePath
    pose.baseOptions.delegate = onGpu ? .GPU : .CPU
    pose.runningMode = .image
    pose.numPoses = Int(NT_CROP_MAX_POSES)
    pose.minPoseDetectionConfidence = Float(NT_CROP_CONFIDENCE)
    pose.minPosePresenceConfidence = Float(NT_CROP_CONFIDENCE)
    pose.shouldOutputSegmentationMasks = false
    let made = try PoseLandmarker(options: pose)
    try autoreleasepool { _ = try made.detect(image: try MPImage(pixelBuffer: empty)) }
    return made
  }

  func findPeople(in picture: PixelView, part: PicturePart) throws -> [PersonBox] {
    try autoreleasepool {
      try Self.cut(picture, part, to: tile)
      let size = Double(NT_TILE_SIZE)
      return try detector.detect(image: try MPImage(pixelBuffer: tile)).detections.map { found in
        let b = found.boundingBox
        return PersonBox(
          x0: Double(b.minX) / size, y0: Double(b.minY) / size, x1: Double(b.maxX) / size, y1: Double(b.maxY) / size,
          score: Double(found.categories.first?.score ?? 0))
      }
    }
  }

  func lookCloser(at picture: PixelView, part: PicturePart, into landmarks: PoseLandmarks) throws {
    try autoreleasepool {
      try Self.cut(picture, part, to: crop)
      landmarks.take(try closeLook.detect(image: try MPImage(pixelBuffer: crop)))
    }
  }

  /// Upright and not mirrored, like `picture`, and in the same order of colours (BGRA).
  private static func cut(_ picture: PixelView, _ part: PicturePart, to target: CVPixelBuffer) throws {
    let done = try PixelBuffers.withPixels(of: target, readOnly: false) { to, rowBytes in
      nt_cut(
        picture.data.assumingMemoryBound(to: UInt8.self), Int32(picture.width), Int32(picture.height), Int32(picture.rowBytes), part.x, part.y, part.width,
        part.height, to.assumingMemoryBound(to: UInt8.self), Int32(CVPixelBufferGetWidth(target)), Int32(CVPixelBufferGetHeight(target)), Int32(rowBytes))
    }
    guard done == 1 else { throw PixelBufferError("the part of the picture cannot be cut out") }
  }
}

extension PoseLandmarks {
  /// Replaces everybody with the people in `result`.
  func take(_ result: PoseLandmarkerResult) {
    removeAll()
    for person in result.landmarks where person.count >= Self.perPose {
      guard let pose = addPose() else { break }
      for i in 0..<Self.perPose {
        let point = person[i]
        set(
          pose: pose, landmark: i, x: point.x, y: point.y, z: point.z, visibility: point.visibility?.floatValue, presence: point.presence?.floatValue)
      }
    }
  }
}
