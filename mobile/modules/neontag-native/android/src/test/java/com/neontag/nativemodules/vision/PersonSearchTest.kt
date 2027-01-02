package com.neontag.nativemodules.vision

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules themselves are C++ (mobile/__tests__/nativeFinder.test.ts, ios/Tests/PersonSearchTests.swift). Here: what is called when. */
class PersonSearchTest {
  private var now = 1000.0
  private val calls = mutableListOf<String>()

  private inner class FakeRules(var tiles: Int = 3, var crop: Boolean = true) : FinderRules {
    override fun reset() { calls += "reset" }

    override fun start(nowMs: Double, baseMs: Double, width: Int, height: Int, crop: Crop): Int {
      calls += "start $nowMs $baseMs $width $height ${crop.x}"
      return tiles
    }

    override fun tile(tile: Int, out: DoubleArray) = doubleArrayOf(tile * 280.0, 0.0, 360.0, 360.0).copyInto(out).let {}

    override fun box(tile: Int, x0: Double, y0: Double, x1: Double, y1: Double, score: Double) { calls += "box $tile $x0 $score" }

    override fun look(landmarks: FloatArray, count: Int) { calls += "look $count ${landmarks[0]}" }

    override fun nextCrop(out: DoubleArray): Boolean {
      doubleArrayOf(-5.0, 10.0, 60.0, 60.0).copyInto(out)
      return crop
    }

    override fun takeCrop(landmarks: FloatArray, count: Int) { calls += "takeCrop $count ${landmarks[0]}" }

    override fun finish(nowMs: Double, searchMs: Double, closerMs: Double, landmarks: FloatArray, people: FloatArray): Int {
      calls += "finish $nowMs $searchMs $closerMs"
      landmarks[0] = 0.9f
      people[0] = 2f
      return 3
    }

    override fun stats(out: DoubleArray) = out.fill(7.0)

    override fun close() { calls += "close rules" }
  }

  private inner class FakeModels(var broken: Boolean = false) : FinderModels {
    override fun findPeople(picture: PixelImage, part: DoubleArray, tile: Int, rules: FinderRules) {
      now += 10
      if (broken) throw IllegalStateException("broken")
      rules.box(tile, part[0], 0.0, 1.0, 1.0, 0.5)
    }

    override fun lookCloser(picture: PixelImage, part: DoubleArray, landmarks: FloatArray): Int {
      calls += "lookCloser ${part.toList()}"
      now += 30
      landmarks[0] = 0.5f
      return 1
    }

    override fun close() {
      calls += "close models"
      if (broken) throw IllegalStateException("broken")
    }
  }

  private val picture = PixelImage(ByteBuffer.allocateDirect(4), 640, 360, 640 * 4)
  private val landmarks = FloatArray(FrameWriter.MAX_POSES * FrameWriter.LANDMARK_FLOATS) { 0.1f }
  private val people = FloatArray(FrameWriter.MAX_POSES * FinderRules.PERSON_FLOATS)
  private val scene = FinderScene(1, 1, 90)

  private fun PersonSearch.run(scene: FinderScene = this@PersonSearchTest.scene) = run(picture, Crop.FULL, scene, landmarks, 2, people, 25.0)

  @Test
  fun searchesTheTilesThenLooksCloser() {
    val search = PersonSearch(FakeRules(), FakeModels()) { now }
    assertEquals(3, search.run())
    assertEquals(
        listOf(
            "reset", "start 1000.0 25.0 640 360 0.0", "box 0 0.0 0.5", "box 1 280.0 0.5", "look 2 0.1", "lookCloser [-5.0, 10.0, 60.0, 60.0]",
            "takeCrop 1 0.5", "finish 1050.0 20.0 30.0"),
        calls)
    assertEquals(0.9f, landmarks[0])
    assertEquals(50.0, search.lastMs, 0.0)
  }

  @Test
  fun withoutTilesAndCropOnlyTheKnownPeopleMoveOn() {
    val search = PersonSearch(FakeRules(tiles = 0, crop = false), FakeModels()) { now }
    search.run()
    assertEquals(listOf("look 2 0.1", "finish 1000.0 0.0 0.0"), calls.drop(2))
  }

  @Test
  fun tooSlowChangesNothing() {
    val search = PersonSearch(FakeRules(tiles = FinderRules.OFF), FakeModels()) { now }
    assertEquals(FinderRules.OFF, search.run())
    assertEquals(2, calls.size)
    assertEquals(0.1f, landmarks[0])
    assertEquals(0.0, search.lastMs, 0.0)
  }

  @Test
  fun forgetsPeopleOnlyInAnotherScene() {
    val search = PersonSearch(FakeRules(tiles = 0, crop = false), FakeModels()) { now }
    for (s in listOf(scene, scene.copy(), scene.copy(generation = 2), scene.copy(generation = 2), scene.copy(rotation = 270))) search.run(s)
    assertEquals(3, calls.count { it == "reset" })
  }

  @Test
  fun aFailureLeavesTheSkeletonsAloneAndEverythingIsClosed() {
    val search = PersonSearch(FakeRules(), FakeModels(broken = true)) { now }
    assertThrows(IllegalStateException::class.java) { search.run() }
    assertTrue(landmarks.all { it == 0.1f })
    assertThrows(IllegalStateException::class.java) { search.close() }
    assertEquals(listOf("close models", "close rules"), calls.takeLast(2))
  }

  @Test
  fun theCloserLookGoesToTheCpuWhenTheGpuFails() {
    val tried = mutableListOf<Boolean>()
    fun make(useGpu: Boolean, broken: Set<Boolean>): Boolean =
        onGpuOrCpu(useGpu) {
          tried += it
          check(it !in broken) { "gpu $it" }
          it
        }
    assertTrue(make(true, emptySet()))
    assertFalse(make(false, emptySet()))
    assertFalse(make(true, setOf(true)))
    assertEquals(listOf(true, false, true, false), tried)
    val error = assertThrows(IllegalStateException::class.java) { make(true, setOf(true, false)) }
    assertEquals("gpu false", error.message)
    assertEquals("gpu true", error.suppressed.single().message)
  }

  private class Item : AutoCloseable {
    var closed = 0

    override fun close() {
      closed++
    }
  }

  @Test
  fun aHandoverClosesWhatNobodyTakes() {
    val taken = Item()
    val left = Item()
    val late = Item()
    val handover = Handover<Item>()
    assertEquals(null, handover.take())
    handover.offer(taken)
    assertSame(taken, handover.take())
    assertEquals(null, handover.take())
    handover.offer(left)
    handover.close()
    handover.offer(late)
    handover.close()
    assertEquals(null, handover.take())
    assertEquals(listOf(0, 1, 1), listOf(taken.closed, left.closed, late.closed))
  }

  @Test
  fun noticesACallThatNeverReturns() {
    val watch = HangWatch()
    assertFalse(watch.isStuck(1e9))
    watch.during(1000.0) {
      assertFalse(watch.isStuck(5900.0))
      assertTrue(watch.isStuck(6100.0))
      assertThrows(IllegalStateException::class.java) { watch.during<Unit>(6000.0) { throw IllegalStateException() } }
      assertTrue(watch.isStuck(6100.0))
    }
    assertFalse(watch.isStuck(1e9))
  }
}
