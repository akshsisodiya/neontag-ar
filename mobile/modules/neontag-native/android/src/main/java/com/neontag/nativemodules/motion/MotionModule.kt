package com.neontag.nativemodules.motion

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.Display
import com.facebook.react.bridge.ArrayBuffer
import com.facebook.react.bridge.ReactApplicationContext
import com.neontag.nativemodules.spec.NativeNeonTagMotionSpec
import com.neontag.nativemodules.vision.PoseMath

/**
 * The phone's rotation (docs/design/native-app.md, "Motion contract"). The game rotation vector does not use the magnetic field, so
 * the picture never jumps near metal; the rotation vector adds where north is. Android asks the player nothing for these sensors.
 */
class MotionModule(context: ReactApplicationContext) : NativeNeonTagMotionSpec(context) {

  private val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
  private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
  private val samples = MotionSamples()

  /** One run of the sensors: a reading that is still on its way after a stop belongs to nobody. */
  private inner class Run {
    private val thread = HandlerThread("NeonTagMotion").apply { start() }
    @Volatile private var over = false
    private val listeners = ArrayList<SensorEventListener>()

    fun listen(sensor: Sensor, kind: Int, periodUs: Int): Boolean {
      val listener =
          object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
              if (!over) take(event, kind)
            }

            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) = Unit
          }
      listeners.add(listener)
      return sensors.registerListener(listener, sensor, periodUs, Handler(thread.looper))
    }

    fun end() {
      over = true
      listeners.forEach(sensors::unregisterListener)
      thread.quitSafely()
    }
  }

  private var run: Run? = null

  override fun getName(): String = NAME

  @Synchronized
  override fun start(): Boolean {
    if (run != null) return true
    val north = sensors.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    // A phone without a gyroscope has only the one with the compass.
    val turn = sensors.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR) ?: north ?: return false
    samples.clear()
    val next = Run()
    if (!next.listen(turn, MotionSamples.RELATIVE, TURN_PERIOD_US)) {
      next.end()
      return false
    }
    if (north != null) next.listen(north, MotionSamples.ABSOLUTE, NORTH_PERIOD_US)
    run = next
    return true
  }

  @Synchronized
  override fun stop(): Boolean {
    run?.end()
    run = null
    samples.clear()
    return true
  }

  // JS thread. `target` is only valid during this call.
  override fun readSamples(target: ArrayBuffer): Double = samples.moveTo(target.bytes, screenAngle()).toDouble()

  override fun invalidate() {
    stop()
    super.invalidate()
  }

  /** Surface.ROTATION_0..270 are 0..3, counted like screen.orientation.angle. */
  private fun screenAngle(): Int = (displays.getDisplay(Display.DEFAULT_DISPLAY)?.rotation ?: 0) * 90

  private fun take(event: SensorEvent, kind: Int) {
    val v = event.values
    if (v.size < 4) return
    // Sensors stamp with elapsedRealtimeNanos(), some phones with nanoTime(): the same question as for camera pictures.
    val at = PoseMath.captureTimeMs(event.timestamp, realtime = true, System.nanoTime(), SystemClock.elapsedRealtimeNanos())
    samples.add(kind, at, v[0].toDouble(), v[1].toDouble(), v[2].toDouble(), v[3].toDouble())
  }

  companion object {
    const val NAME = "NeonTagMotion"
    /** 50 readings per second; Android wants a permission only above 200. */
    private const val TURN_PERIOD_US = 20_000
    private const val NORTH_PERIOD_US = 100_000
  }
}
