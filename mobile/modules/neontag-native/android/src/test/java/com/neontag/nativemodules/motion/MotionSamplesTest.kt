package com.neontag.nativemodules.motion

import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as ios/Tests/MotionSamplesTests.swift. */
class MotionSamplesTest {
  private fun fetch(s: MotionSamples, values: Int = 100, angle: Int = 90): List<Double> {
    val buffer = ByteBuffer.allocateDirect(values * 8).order(ByteOrder.nativeOrder())
    val bytes = s.moveTo(buffer, angle)
    return List(bytes / 8) { buffer.getDouble(it * 8) }
  }

  private fun times(read: List<Double>) = List(read[1].toInt()) { read[3 + it * 6 + 1] }

  private fun MotionSamples.addAt(time: Double) = add(MotionSamples.RELATIVE, time, 0.0, 0.0, 0.0, 1.0)

  @Test
  fun `writes header and readings once`() {
    val s = MotionSamples()
    s.add(MotionSamples.RELATIVE, 10.5, 0.1, 0.2, 0.3, 0.9)
    s.add(MotionSamples.ABSOLUTE, 11.5, -0.1, -0.2, -0.3, -0.9)
    assertEquals(listOf(1.0, 2.0, 270.0, 0.0, 10.5, 0.1, 0.2, 0.3, 0.9, 1.0, 11.5, -0.1, -0.2, -0.3, -0.9), fetch(s, angle = 270))
    assertEquals(listOf(1.0, 0.0, 90.0), fetch(s))
  }

  @Test
  fun `a full buffer drops the oldest`() {
    val s = MotionSamples(3)
    for (i in 1..5) s.addAt(i.toDouble())
    assertEquals(listOf(3.0, 4.0, 5.0), times(fetch(s)))
    s.addAt(6.0)
    assertEquals(listOf(6.0), times(fetch(s)))
  }

  @Test
  fun `a small target gets the rest later`() {
    val s = MotionSamples()
    for (i in 1..3) s.addAt(i.toDouble())
    assertEquals(listOf(1.0, 2.0), times(fetch(s, values = 3 + 2 * 6 + 5)))
    assertEquals(listOf(3.0), times(fetch(s)))
    assertEquals(emptyList<Double>(), fetch(s, values = 2))
  }

  @Test
  fun `clear forgets and broken values are left out`() {
    val s = MotionSamples()
    s.addAt(1.0)
    s.clear()
    s.addAt(Double.NaN)
    s.add(MotionSamples.RELATIVE, 2.0, Double.POSITIVE_INFINITY, 0.0, 0.0, 1.0)
    assertEquals(0.0, fetch(s)[1], 0.0)
  }
}
