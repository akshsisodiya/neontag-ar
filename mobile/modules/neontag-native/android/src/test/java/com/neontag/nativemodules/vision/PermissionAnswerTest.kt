package com.neontag.nativemodules.vision

import org.junit.Assert.assertEquals
import org.junit.Test

class PermissionAnswerTest {
  private fun answer(
      granted: Boolean = false, interrupted: Boolean = false, could: Boolean = false, can: Boolean = false, ms: Long = 3000,
  ) = permissionAnswer(granted, interrupted, could, can, ms)

  @Test
  fun tellsWhetherAskingAgainMakesSense() {
    assertEquals("granted", answer(granted = true))
    assertEquals("first refusal", "denied", answer(can = true))
    assertEquals("second refusal", "blocked", answer(could = true))
    assertEquals("no dialog any more", "blocked", answer(ms = 50))
    assertEquals("dismissed the first time", "denied", answer())
    assertEquals("interrupted at once", "denied", answer(interrupted = true, ms = 50))
  }
}
