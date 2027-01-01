package com.neontag.nativemodules.signin

import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInTest {
  private fun key(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

  @Test
  fun makesKeysThatTheServerAccepts() {
    val keys = List(200) { randomKey() }
    assertTrue(keys.all { Regex("[A-Za-z0-9_-]{43}").matches(it) })
    assertEquals(200, keys.toSet().size)
  }

  /** The example of RFC 7636, appendix B. */
  @Test
  fun makesTheChallengeOfAVerifier() {
    assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
  }

  @Test
  fun sealsAndOpens() {
    val key = key()
    val text = "{\"server\":\"https://play.example\",\"token\":\"ä 小\"}"
    val sealed = SecretBox.seal(key, "a", text)
    assertEquals(text, SecretBox.open(key, "a", sealed))
    assertNotEquals("never the same twice", sealed, SecretBox.seal(key, "a", text))
  }

  @Test
  fun refusesWhatWasNotSealedLikeThis() {
    val key = key()
    val sealed = SecretBox.seal(key, "a", "secret")
    assertThrows(GeneralSecurityException::class.java) { SecretBox.open(key, "b", sealed) }
    assertThrows(GeneralSecurityException::class.java) { SecretBox.open(key(), "a", sealed) }
    val changed = (if (sealed[20] == 'A') 'B' else 'A').let { sealed.replaceRange(20, 21, it.toString()) }
    assertThrows(GeneralSecurityException::class.java) { SecretBox.open(key, "a", changed) }
    assertThrows(IllegalArgumentException::class.java) { SecretBox.open(key, "a", "AAAA") }
    assertThrows(IllegalArgumentException::class.java) { SecretBox.open(key, "a", "not base64!") }
  }
}
