package com.neontag.nativemodules.haptics

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.neontag.nativemodules.spec.NativeNeonTagHapticsSpec

/** Short vibrations during the match. Phones without a motor do nothing. */
class HapticsModule(context: ReactApplicationContext) : NativeNeonTagHapticsSpec(context) {

  private val vibrator: Vibrator? by lazy {
    val found =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
    found?.takeIf { it.hasVibrator() }
  }

  override fun getName(): String = NAME

  override fun vibrate(pattern: ReadableArray) {
    val motor = vibrator ?: return
    // Android starts with a pause.
    val timings = LongArray(pattern.size() + 1)
    for (i in 0 until pattern.size()) timings[i + 1] = pattern.getDouble(i).toLong().coerceIn(0, MAX_MS)
    // A pattern without any time in it is an error for Android; here it means: stop.
    if (timings.all { it == 0L }) motor.cancel() else motor.vibrate(VibrationEffect.createWaveform(timings, -1))
  }

  override fun invalidate() {
    vibrator?.cancel()
    super.invalidate()
  }

  companion object {
    const val NAME = "NeonTagHaptics"
    private const val MAX_MS = 1000L
  }
}
