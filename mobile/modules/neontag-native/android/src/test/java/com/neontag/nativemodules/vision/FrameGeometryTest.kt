package com.neontag.nativemodules.vision

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameGeometryTest {
  private fun source(g: FrameGeometry, i: Double, j: Double): DoubleArray {
    val m = g.toBuffer
    return doubleArrayOf(m[0] + m[1] * i + m[2] * j, m[3] + m[4] * i + m[5] * j)
  }

  /** Corners of the detector input: top left, top right, bottom left. */
  private fun corners(g: FrameGeometry): List<List<Double>> {
    val w = g.inputWidth.toDouble()
    val h = g.inputHeight.toDouble()
    return listOf(source(g, 0.0, 0.0), source(g, w, 0.0), source(g, 0.0, h)).map { it.toList() }
  }

  @Test
  fun bothLandscapeDirectionsKeepTheSizeAndTurnThePicture() {
    val a = FrameGeometry(1280, 720, 0, Crop.FULL, 640)
    val b = FrameGeometry(1280, 720, 180, Crop.FULL, 640)
    for (g in listOf(a, b)) {
      assertEquals(listOf(1280, 720, 640, 360), listOf(g.width, g.height, g.inputWidth, g.inputHeight))
    }
    assertEquals(listOf(listOf(0.0, 0.0), listOf(1280.0, 0.0), listOf(0.0, 720.0)), corners(a))
    assertEquals(listOf(listOf(1280.0, 720.0), listOf(0.0, 720.0), listOf(1280.0, 0.0)), corners(b))
  }

  @Test
  fun quarterTurnsSwapTheSides() {
    // Turning the buffer clockwise by 90 degrees puts its bottom left corner at the top left.
    val a = FrameGeometry(1280, 720, 90, Crop.FULL, 640)
    assertEquals(listOf(720, 1280, 360, 640), listOf(a.width, a.height, a.inputWidth, a.inputHeight))
    assertEquals(listOf(listOf(0.0, 720.0), listOf(0.0, 0.0), listOf(1280.0, 720.0)), corners(a))
    // By 270 degrees: its top right corner.
    val b = FrameGeometry(1280, 720, 270, Crop.FULL, 640)
    assertEquals(listOf(listOf(1280.0, 0.0), listOf(1280.0, 720.0), listOf(0.0, 0.0)), corners(b))
  }

  @Test
  fun cropRefersToTheUprightPicture() {
    val crop = Crop(0.25, 0.5, 0.5, 0.25)
    val upright = FrameGeometry(1280, 720, 0, crop, 640)
    assertEquals(listOf(640, 180), listOf(upright.inputWidth, upright.inputHeight))
    assertEquals(listOf(listOf(320.0, 360.0), listOf(960.0, 360.0), listOf(320.0, 540.0)), corners(upright))
    val turned = FrameGeometry(1280, 720, 180, crop, 640)
    assertEquals(listOf(listOf(960.0, 360.0), listOf(320.0, 360.0), listOf(960.0, 180.0)), corners(turned))
  }

  @Test
  fun inputIsNeverEnlargedAndRoundsLikeTheWebApp() {
    val zoomed = FrameGeometry(1280, 720, 0, Crop(0.4, 0.4, 0.2, 0.2), 640)
    assertEquals(listOf(256, 144), listOf(zoomed.inputWidth, zoomed.inputHeight))
    // 720 * 0.3 * 640 / 768 = 180; 0.35 of 1280 x 0.35 of 721 = 448 x 252.35.
    val odd = FrameGeometry(1280, 721, 0, Crop(0.0, 0.0, 0.35, 0.35), 640)
    assertEquals(listOf(448, 252), listOf(odd.inputWidth, odd.inputHeight))
    // Half a pixel rounds up, as Math.round() does.
    val half = FrameGeometry(10, 5, 0, Crop(0.0, 0.0, 1.0, 0.5), 640)
    assertEquals(3, half.inputHeight)
    val tiny = FrameGeometry(10, 10, 0, Crop(0.0, 0.0, 0.05, 0.05), 640)
    assertEquals(listOf(1, 1), listOf(tiny.inputWidth, tiny.inputHeight))
  }

  @Test
  fun everyInputPixelLiesInsideTheBuffer() {
    for (rotation in listOf(0, 90, 180, 270)) {
      val g = FrameGeometry(1280, 720, rotation, Crop(0.5, 0.1, 0.5, 0.9), 256)
      for (i in listOf(0.5, g.inputWidth - 0.5)) {
        for (j in listOf(0.5, g.inputHeight - 0.5)) {
          val (x, y) = source(g, i, j)
          assertTrue("$rotation: $x, $y", x > 0 && x < 1280 && y > 0 && y < 720)
        }
      }
    }
  }

  @Test
  fun recognisesTheSameGeometry() {
    val g = FrameGeometry(1280, 720, 0, Crop.FULL, 640)
    assertTrue(g.matches(1280, 720, 0, Crop(0.0, 0.0, 1.0, 1.0)))
    assertTrue(!g.matches(1280, 720, 180, Crop.FULL))
    assertTrue(!g.matches(1280, 720, 0, Crop(0.1, 0.0, 0.5, 1.0)))
    assertArrayEquals(doubleArrayOf(0.0, 2.0, 0.0, 0.0, 0.0, 2.0), g.toBuffer, 0.0)
  }
}
