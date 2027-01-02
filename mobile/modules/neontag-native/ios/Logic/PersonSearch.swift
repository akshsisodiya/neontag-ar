import Foundation
#if SWIFT_PACKAGE
import NeonTagFrame
#endif

/// Part of the analysed picture, px. It may reach over the edge.
struct PicturePart: Equatable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

/// A person found by the detector: corners 0..1 of the part that was searched.
struct PersonBox {
  let x0: Double
  let y0: Double
  let x1: Double
  let y1: Double
  let score: Double
}

/// The person detector and the pose model for the closer look.
protocol FinderModels: AnyObject {
  func findPeople(in picture: PixelView, part: PicturePart) throws -> [PersonBox]
  /// Replaces the content of `landmarks` with the people in `part`, 0..1 of it.
  func lookCloser(at picture: PixelView, part: PicturePart, into landmarks: PoseLandmarks) throws
}

/// Finds people whom the pose model misses, with the rules of cpp/neontag_finder.h: the counterpart of run() in
/// client/src/ar/finderEngine.ts. Used from one queue only.
final class PersonSearch<Models: FinderModels> {
  private let finder = nt_finder_create()!
  private let models: Models
  private let now: () -> Double
  private let closer = PoseLandmarks()
  private var scene: SceneId?
  /// Milliseconds of the last picture spent here.
  private(set) var lastMs = 0.0

  init(models: Models, now: @escaping () -> Double) {
    self.models = models
    self.now = now
  }

  deinit { nt_finder_destroy(finder) }

  var stats: nt_finder_stats {
    var out = nt_finder_stats()
    nt_finder_get_stats(finder, &out)
    return out
  }

  /// `landmarks` holds what the pose model found in `picture` and afterwards everybody who was found. `crop`: what the picture shows of the
  /// camera picture. `baseMs`: work on this picture without the finder. After an error `landmarks` is as it was, and the models are broken.
  func run(_ picture: PixelView, crop: CropRegion, scene: SceneId, landmarks: PoseLandmarks, baseMs: Double) throws {
    lastMs = 0
    if self.scene != scene { nt_finder_reset(finder) }
    self.scene = scene
    let start = now()
    let tiles = nt_finder_start(finder, start, baseMs, Int32(picture.width), Int32(picture.height), crop.x, crop.y, crop.w, crop.h)
    // Too slow here: only the skeletons.
    guard tiles != NT_FINDER_OFF else { return }
    for tile: Int32 in 0..<2 where tiles & (1 << tile) != 0 {
      for b in try models.findPeople(in: picture, part: part(of: tile)) { nt_finder_box(finder, tile, b.x0, b.y0, b.x1, b.y1, b.score) }
    }
    let searched = now()
    nt_finder_look(finder, landmarks.values, Int32(landmarks.count))
    var at = (0.0, 0.0, 0.0)
    let wanted = withUnsafeMutableBytes(of: &at) { nt_finder_next_crop(finder, $0.bindMemory(to: Double.self).baseAddress) }
    if wanted != 0 {
      try models.lookCloser(at: picture, part: PicturePart(x: at.0, y: at.1, width: at.2, height: at.2), into: closer)
      nt_finder_take_crop(finder, closer.values, Int32(closer.count))
    }
    let end = now()
    landmarks.replace { values, people in Int(nt_finder_finish(finder, end, searched - start, end - searched, values, people)) }
    lastMs = now() - start
  }

  private func part(of tile: Int32) -> PicturePart {
    var t = (0.0, 0.0, 0.0, 0.0)
    withUnsafeMutableBytes(of: &t) { nt_finder_tile(finder, tile, $0.bindMemory(to: Double.self).baseAddress) }
    return PicturePart(x: t.0, y: t.1, width: t.2, height: t.3)
  }
}

/// What `make` gives on the GPU when `useGpu`, or else, when that fails, on the CPU. Not in the background, where iOS refuses GPU work: there
/// the error is thrown, and the GPU gets another try later.
func onGpuOrCpu<T>(_ useGpu: Bool, inBackground: () -> Bool, make: (_ onGpu: Bool) throws -> T) throws -> T {
  guard useGpu else { return try make(false) }
  do {
    return try make(true)
  } catch {
    if inBackground() { throw error }
    return try make(false)
  }
}

/// When the person finder is loaded: after the first pictures, so it never delays them, and once. A failure in the background, where iOS
/// refuses GPU work, gets another try, and a finder that broke while it used the GPU gets one on the CPU.
struct FinderLoading {
  private static let maxTries = 3
  private var pictures = 0
  private var tries = 0
  private var busy = false
  /// From now on the closer look does not use the GPU.
  private(set) var cpuOnly = false

  /// After every analysed picture. True: load now, and report the end with loaded() or failed().
  mutating func isDue() -> Bool {
    guard !busy, tries < Self.maxTries else { return false }
    pictures += 1
    guard pictures >= Int(NT_FINDER_AFTER) else { return false }
    busy = true
    tries += 1
    return true
  }

  /// Loading failed, or the finder broke while it worked.
  mutating func failed(inBackground: Bool, onGpu: Bool) {
    busy = false
    pictures = 0
    if inBackground { return }
    tries = onGpu ? Self.maxTries - 1 : Self.maxTries
    cpuOnly = cpuOnly || onGpu
  }
}

/// Knows whether a call of the person finder never came back. The pose detector is then restarted by NativeVisionPipeline.ts and has to go on
/// without the finder, or it would hang again. Any thread.
final class HangWatch {
  static let finder = HangWatch()
  private static let limitMs = 5000.0
  private let lock = NSLock()
  private var running: [ObjectIdentifier: Double] = [:]

  func during<T>(_ owner: AnyObject, nowMs: Double, _ work: () throws -> T) rethrows -> T {
    let id = ObjectIdentifier(owner)
    lock.lock()
    running[id] = nowMs
    lock.unlock()
    defer {
      lock.lock()
      running[id] = nil
      lock.unlock()
    }
    return try work()
  }

  func isStuck(nowMs: Double) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return running.values.contains { nowMs - $0 > Self.limitMs }
  }
}
