package com.neontag.nativemodules.vision

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Test

class ResultSlotTest {
  private var signals = 0
  private val slot = ResultSlot(8) { signals++ }
  private val target = ByteBuffer.allocateDirect(8)

  private fun publish(value: Int) = slot.publish { it.putInt(value); 4 }

  @Test
  fun keepsOnlyTheNewestAndSignalsOnce() {
    publish(1)
    publish(2)
    publish(3)
    assertEquals(1, signals)
    assertEquals(4, slot.read(target))
    assertEquals(3, target.getInt(0))
    assertEquals(0, slot.read(target))
    publish(4)
    assertEquals(2, signals)
    assertEquals(4, slot.read(target))
    assertEquals(4, target.getInt(0))
  }

  @Test
  fun clearForgetsTheResultAndTheSignal() {
    publish(1)
    slot.clear()
    assertEquals(0, slot.read(target))
    publish(2)
    assertEquals(2, signals)
  }

  @Test
  fun droppedResultsAreNotSignalled() {
    slot.publish { 0 }
    assertEquals(0, signals)
  }
}
