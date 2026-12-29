import AVFoundation

/// Short sounds during the match, over the music of other apps; the silent switch mutes them. All work is done on one queue, because
/// starting a player can take some milliseconds.
@objc(NTSoundController)
public final class SoundController: NSObject {
  @objc public static let shared = SoundController()
  /// Sounds that can follow each other so fast that they overlap; they get this many players, the others one. Each player holds buffers.
  private static let overlapping: Set<String> = [
    "shot_blaster", "shot_rifle", "shot_rail", "shot_nova", "remote_shot", "hit", "headshot", "hurt", "shield_hit", "empty",
  ]
  private static let voices = 3

  private let queue = DispatchQueue(label: "NeonTagSound", qos: .userInteractive)
  // Queue only.
  private var players: [String: [AVAudioPlayer]] = [:]
  private var next: [String: Int] = [:]
  private var names: [String] = []

  override private init() {
    super.init()
    // Rare: iOS restarted its sound system. All players are dead then.
    NotificationCenter.default.addObserver(
      self, selector: #selector(servicesWereReset), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
  }

  @objc private func servicesWereReset() {
    queue.async { [self] in
      players.removeAll()
      load()
    }
  }

  @objc public func prepare(_ names: [String]) {
    queue.async { [self] in
      guard players.isEmpty else { return }
      self.names = names
      load()
    }
  }

  private func load() {
    // Ambient: mixes with others and follows the silent switch.
    try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [])
    for name in names {
      guard let url = Self.file(name) else { continue }
      // A match without one sound is better than none.
      players[name] = (0..<(Self.overlapping.contains(name) ? Self.voices : 1)).compactMap { _ in
        guard let player = try? AVAudioPlayer(contentsOf: url) else { return nil }
        player.prepareToPlay()
        return player
      }
    }
  }

  @objc(play:volume:)
  public func play(_ name: String, volume: Double) {
    queue.async { [self] in
      guard let voices = players[name], !voices.isEmpty else { return }
      let index = next[name, default: 0] % voices.count
      next[name] = index + 1
      let player = voices[index]
      player.volume = Float(min(max(volume, 0), 1))
      player.currentTime = 0
      player.play()
    }
  }

  @objc public func stopAll() {
    queue.async { [self] in
      for player in players.values.joined() where player.isPlaying {
        player.stop()
        // stop() gives the buffers back.
        player.prepareToPlay()
      }
    }
  }

  /// Bundle "NeonTagSounds" of NeonTagNative.podspec.
  private static func file(_ name: String) -> URL? {
    guard let url = Bundle(for: SoundController.self).url(forResource: "NeonTagSounds", withExtension: "bundle") else { return nil }
    return Bundle(url: url)?.url(forResource: name, withExtension: "wav")
  }
}
