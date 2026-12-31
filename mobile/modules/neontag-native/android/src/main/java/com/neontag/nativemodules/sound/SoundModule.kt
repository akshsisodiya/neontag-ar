package com.neontag.nativemodules.sound

import android.media.AudioAttributes
import android.media.SoundPool
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.neontag.nativemodules.spec.NativeNeonTagSoundSpec
import java.io.IOException

/** Short sounds during the match. It takes no audio focus, so music of other apps goes on. */
class SoundModule(private val context: ReactApplicationContext) : NativeNeonTagSoundSpec(context) {

  private val sounds = HashMap<String, Int>()
  /** The newest streams; SoundPool ends the oldest one when more are asked for. */
  private val streams = IntArray(MAX_STREAMS)
  private var next = 0
  private var pool: SoundPool? = null

  override fun getName(): String = NAME

  @Synchronized
  override fun prepare(names: ReadableArray) {
    if (pool != null) return
    val usage =
        AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_GAME)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
    val created = SoundPool.Builder().setMaxStreams(MAX_STREAMS).setAudioAttributes(usage).build()
    pool = created
    for (i in 0 until names.size()) {
      val name = names.getString(i) ?: continue
      try {
        // Android packs .wav files uncompressed, which openFd() needs. SoundPool reads them on a thread of its own.
        context.assets.openFd("sounds/$name.wav").use { sounds[name] = created.load(it, 1) }
      } catch (_: IOException) {
        // A match without one sound is better than none.
      }
    }
  }

  @Synchronized
  override fun play(name: String, volume: Double) {
    val sound = sounds[name] ?: return
    val v = volume.toFloat().coerceIn(0f, 1f)
    // 0: not loaded yet, or no stream left.
    val stream = pool?.play(sound, v, v, 1, 0, 1f) ?: 0
    if (stream == 0) return
    streams[next] = stream
    next = (next + 1) % streams.size
  }

  @Synchronized
  override fun stopAll() {
    for (stream in streams) if (stream != 0) pool?.stop(stream)
    streams.fill(0)
  }

  @Synchronized
  override fun invalidate() {
    pool?.release()
    pool = null
    sounds.clear()
    super.invalidate()
  }

  companion object {
    const val NAME = "NeonTagSound"
    private const val MAX_STREAMS = 12
  }
}
