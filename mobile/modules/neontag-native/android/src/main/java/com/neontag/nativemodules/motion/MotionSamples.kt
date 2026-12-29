package com.neontag.nativemodules.motion

import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The newest readings until JS fetches them, in the layout of src/specs/NativeNeonTagMotion.ts. Counterpart: ios/Logic/MotionSamples.swift. */
class MotionSamples(private val capacity: Int = 128) {
  private val values = DoubleArray(capacity * SAMPLE_VALUES)
  private var first = 0
  private var count = 0

  /** Called by the sensor thread. A full buffer drops its oldest reading. Broken values are left out. */
  @Synchronized
  fun add(kind: Int, timeMs: Double, x: Double, y: Double, z: Double, w: Double) {
    if (!(timeMs + x + y + z + w).isFinite()) return
    if (count == capacity) {
      first = (first + 1) % capacity
      count--
    }
    val at = (first + count) % capacity * SAMPLE_VALUES
    values[at] = kind.toDouble()
    values[at + 1] = timeMs
    values[at + 2] = x
    values[at + 3] = y
    values[at + 4] = z
    values[at + 5] = w
    count++
  }

  @Synchronized
  fun clear() {
    count = 0
  }

  /** Moves out as many readings as fit into [target]; the rest stays for the next call. Returns the bytes written. */
  @Synchronized
  fun moveTo(target: ByteBuffer, screenAngle: Int): Int {
    val out = target.duplicate().order(ByteOrder.nativeOrder())
    out.clear()
    val room = out.capacity() / Double.SIZE_BYTES - HEADER_VALUES
    if (room < 0) return 0
    val moved = minOf(count, room / SAMPLE_VALUES)
    out.putDouble(LAYOUT_VERSION.toDouble()).putDouble(moved.toDouble()).putDouble(screenAngle.toDouble())
    repeat(moved) {
      val at = first * SAMPLE_VALUES
      for (k in 0 until SAMPLE_VALUES) out.putDouble(values[at + k])
      first = (first + 1) % capacity
    }
    count -= moved
    return out.position()
  }

  companion object {
    const val LAYOUT_VERSION = 1
    const val HEADER_VALUES = 3
    const val SAMPLE_VALUES = 6
    const val RELATIVE = 0
    const val ABSOLUTE = 1
  }
}
