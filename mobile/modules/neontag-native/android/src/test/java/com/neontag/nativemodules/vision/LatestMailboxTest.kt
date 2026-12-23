package com.neontag.nativemodules.vision

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LatestMailboxTest {
  private class Slot(var value: Int = 0)

  private val created = AtomicInteger()
  private val box = LatestMailbox { created.incrementAndGet(); Slot() }

  private fun put(value: Int) {
    val slot = checkNotNull(box.acquire())
    slot.value = value
    box.publish(slot)
  }

  @Test
  fun aSlowConsumerGetsOnlyTheNewest() {
    put(1)
    val busy = checkNotNull(box.take())
    for (i in 2..20) put(i)
    assertEquals(1, busy.value)
    box.discard(busy)
    assertEquals(20, box.take()?.value)
    assertEquals(3, created.get())
  }

  @Test
  fun aConsumerThatHangsDoesNotStopTheProducer() {
    put(1)
    box.take()
    for (i in 2..100) put(i)
    assertNotNull(box.acquire())
  }

  @Test
  fun clearForgetsTheWaitingFrame() {
    put(1)
    box.clear()
    put(2)
    assertEquals(2, box.take()?.value)
  }

  @Test
  fun closeWakesTheConsumer() {
    val done = CountDownLatch(1)
    var got: Slot? = Slot()
    thread {
      got = box.take()
      done.countDown()
    }
    Thread.sleep(20)
    box.close()
    assertTrue(done.await(5, TimeUnit.SECONDS))
    assertNull(got)
    assertNull(box.acquire())
  }

  @Test
  fun concurrentUseNeverGoesBackInTime() {
    val last = 20_000
    var seen = 0
    var ordered = true
    val consumer = thread {
      while (seen < last) {
        val slot = box.take() ?: break
        if (slot.value <= seen) ordered = false
        seen = slot.value
        box.discard(slot)
      }
    }
    for (i in 1..last) put(i)
    consumer.join(10_000)
    assertTrue(ordered)
    assertEquals(last, seen)
  }
}
