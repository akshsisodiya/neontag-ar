package com.neontag.nativemodules.vision

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PoseMathTest {
  private fun v(visibility: Float?, presence: Float?): Float {
    val out = FloatArray(8)
    PoseMath.packLandmark(out, 4, 0.1f, 0.2f, 0.3f, visibility, presence)
    assertArrayEquals(floatArrayOf(0f, 0f, 0f, 0f, 0.1f, 0.2f, 0.3f), out.copyOf(7), 0f)
    return out[7]
  }

  @Test
  fun landmarkConfidenceFollowsTheWebApp() {
    assertEquals(0.4f, v(0.9f, 0.4f), 0f)
    assertEquals(0.3f, v(0.3f, null), 0f)
    assertEquals(0.6f, v(Float.NaN, 0.6f), 0f)
    assertEquals(1f, v(null, null), 0f)
    assertEquals(1f, v(1.2f, 1.1f), 0f)
    assertEquals(0f, v(-0.1f, 0.5f), 0f)
  }

  @Test
  fun captureTimeIsOnTheMonotonicClock() {
    val now = 5_000_000_000_000L
    // This phone slept for an hour.
    val elapsed = now + 3_600_000_000_000L
    val age = 40_000_000L
    val expected = (now - age) / 1e6
    assertEquals(expected, PoseMath.captureTimeMs(now - age, false, now, elapsed), 1e-6)
    assertEquals(expected, PoseMath.captureTimeMs(elapsed - age, true, now, elapsed), 1e-6)
    // The phone declares the wrong clock.
    assertEquals(expected, PoseMath.captureTimeMs(elapsed - age, false, now, elapsed), 1e-6)
    assertEquals(expected, PoseMath.captureTimeMs(now - age, true, now, elapsed), 1e-6)
    // Neither makes sense: arrival time.
    assertEquals(now / 1e6, PoseMath.captureTimeMs(17, true, now, elapsed), 1e-6)
  }

  @Test
  fun videoTimestampsRiseStrictly() {
    val clock = VideoClock()
    assertEquals(listOf(100L, 101L, 102L, 250L, 251L), listOf(100.9, 100.95, 7.0, 250.0, Double.NaN).map(clock::next))
  }

  @Test
  fun trackingIsResetWhenThePictureShowsSomethingElse() {
    val a = TrackingContext(Crop.FULL, 640, 360, generation = 1, camera = 1, rotation = 0)
    assertFalse(a.needsResetAfter(null))
    assertFalse(a.copy().needsResetAfter(a))
    assertFalse(a.copy(crop = Crop(1e-9, 0.0, 1.0, 1.0)).needsResetAfter(a))
    assertTrue(a.copy(crop = Crop(0.25, 0.25, 0.5, 0.5)).needsResetAfter(a))
    assertTrue(a.copy(inputHeight = 480).needsResetAfter(a))
    assertTrue(a.copy(generation = 2).needsResetAfter(a))
    assertTrue(a.copy(camera = 2).needsResetAfter(a))
    // Turned to the other landscape direction: same size, other picture.
    assertTrue(a.copy(rotation = 180).needsResetAfter(a))
  }
}
