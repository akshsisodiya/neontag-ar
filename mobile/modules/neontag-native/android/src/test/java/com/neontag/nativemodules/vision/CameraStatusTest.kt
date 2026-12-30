package com.neontag.nativemodules.vision

import com.neontag.nativemodules.vision.CameraStatus.Action
import com.neontag.nativemodules.vision.CameraStatus.State
import org.junit.Assert.assertEquals
import org.junit.Test

class CameraStatusTest {
  private val events = ArrayList<String>()
  private val answers = ArrayList<String>()
  private val status = CameraStatus { state, error -> events.add(if (error == null) state else "$state ${error.code}") }
  private val info = CameraInfo("environment", 1280, 720)
  private val inUse = VisionException("in_use", "")

  private fun start(name: String = "a") =
      status.start { r -> answers.add(name + " " + r.fold({ "${it.width}x${it.height}" }, { (it as VisionException).code })) }

  private fun ticks(n: Int, foreground: Boolean = true, frames: Long = 0, trouble: VisionException? = null) =
      (1..n).map { status.tick(foreground, frames, trouble) }.last()

  @Test
  fun startIsAnsweredOnceWithTheFirstPicture() {
    start()
    assertEquals(emptyList<String>(), answers)
    status.frames(info)
    status.frames(info)
    assertEquals(listOf("a 1280x720"), answers)
    assertEquals(emptyList<String>(), events)
  }

  @Test
  fun aNewerStartOrAStopCancels() {
    start("a")
    start("b")
    status.stop()
    status.frames(info)
    assertEquals(listOf("a cancelled", "b cancelled"), answers)
    assertEquals(State.OFF, status.state)
  }

  @Test
  fun interruptionsAreReportedOnceAndEndWithPictures() {
    start()
    status.lost()
    status.frames(info)
    status.lost()
    status.lost()
    status.frames(info)
    status.stop()
    status.lost()
    assertEquals(listOf("interrupted", "running"), events)
  }

  @Test
  fun aFailureRejectsTheStartOrIsAnEvent() {
    start("a")
    status.fail(inUse)
    start("b")
    status.frames(info)
    status.fail(inUse)
    status.fail(inUse)
    assertEquals(listOf("a in_use", "b 1280x720"), answers)
    assertEquals(listOf("failed in_use"), events)
  }

  @Test
  fun aCameraThatNeverStartsIsOpenedAgainOnceThenGivenUp() {
    start("a")
    assertEquals(Action.NONE, ticks(CameraStatus.START_TICKS - 1))
    assertEquals(Action.REBIND, ticks(1))
    assertEquals(State.STARTING, status.state)
    assertEquals(Action.NONE, ticks(CameraStatus.START_TICKS - 1))
    assertEquals(Action.RELEASE, ticks(1))
    start("b")
    assertEquals(Action.RELEASE, ticks(CameraStatus.TROUBLE_TICKS, trouble = inUse))
    assertEquals(listOf("a unknown", "b in_use"), answers)
  }

  @Test
  fun aSlowStartIsAnsweredAfterTheSecondOpening() {
    start()
    assertEquals(Action.REBIND, ticks(CameraStatus.START_TICKS))
    status.frames(info)
    assertEquals(listOf("a 1280x720"), answers)
    assertEquals(emptyList<String>(), events)
  }

  @Test
  fun timeInTheBackgroundDoesNotCount() {
    start()
    ticks(CameraStatus.START_TICKS - 1)
    assertEquals(Action.NONE, ticks(100, foreground = false))
    assertEquals(Action.NONE, ticks(CameraStatus.START_TICKS - 1))
    assertEquals(State.STARTING, status.state)
  }

  @Test
  fun aStalledCameraIsReopenedOnceThenGivenUp() {
    start()
    status.frames(info)
    ticks(1, frames = 30)
    assertEquals(Action.NONE, ticks(CameraStatus.STALL_TICKS - 1, frames = 30))
    assertEquals(Action.REBIND, ticks(1, frames = 30))
    // The reopened camera counts from zero again.
    ticks(1, frames = 0)
    assertEquals(Action.RELEASE, ticks(CameraStatus.BACK_TICKS - 1, frames = 0))
    assertEquals(listOf("interrupted", "failed unknown"), events)
  }

  @Test
  fun aReopenedCameraThatWorksGetsAFreshStart() {
    start()
    status.frames(info)
    ticks(1, frames = 30)
    ticks(CameraStatus.STALL_TICKS, frames = 30)
    status.frames(info)
    ticks(1, frames = 5)
    assertEquals(Action.REBIND, ticks(CameraStatus.STALL_TICKS, frames = 5))
    assertEquals(listOf("interrupted", "running", "interrupted"), events)
  }

  @Test
  fun anotherAppMayKeepTheCameraForLong() {
    start()
    status.frames(info)
    status.lost()
    assertEquals(Action.NONE, ticks(600, trouble = inUse))
    status.frames(info)
    assertEquals(listOf("interrupted", "running"), events)
  }
}
