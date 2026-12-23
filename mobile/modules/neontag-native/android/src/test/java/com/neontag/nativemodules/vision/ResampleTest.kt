package com.neontag.nativemodules.vision

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Compiles cpp/resample.cpp for this computer and runs src/test/cpp/resample_test.cpp. Skipped without a C++ compiler. */
class ResampleTest {
  @get:Rule val folder = TemporaryFolder()

  private fun run(vararg command: String): Pair<Int, String> {
    val process = ProcessBuilder(*command).redirectErrorStream(true).start()
    val output = process.inputStream.bufferedReader().readText()
    return process.waitFor() to output
  }

  @Test
  fun rotatesCropsAndScalesPixels() {
    assumeTrue("needs a C++ compiler", runCatching { run("c++", "--version").first == 0 }.getOrDefault(false))
    val program = File(folder.root, "resample_test").path
    val cpp = "src/main/cpp"
    val compiled = run("c++", "-std=c++17", "-O2", "-I$cpp", "$cpp/resample.cpp", "src/test/cpp/resample_test.cpp", "-o", program)
    assertEquals(compiled.second, 0, compiled.first)
    val result = run(program)
    assertEquals(result.second, 0, result.first)
  }
}
