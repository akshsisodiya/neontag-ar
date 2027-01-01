package com.neontag.nativemodules.signin

import java.security.GeneralSecurityException
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Seals small texts with AES-GCM: base64(12 bytes chosen by the key store | sealed text and tag). The name of an entry is part of the
 * seal, so one entry cannot be put in the place of another.
 */
internal object SecretBox {
  private const val CIPHER = "AES/GCM/NoPadding"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128

  @Throws(GeneralSecurityException::class)
  fun seal(key: SecretKey, name: String, text: String): String {
    val cipher = Cipher.getInstance(CIPHER)
    // The Android Keystore insists on choosing the bytes itself.
    cipher.init(Cipher.ENCRYPT_MODE, key)
    check(cipher.iv.size == IV_BYTES)
    cipher.updateAAD(name.toByteArray())
    return Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(text.toByteArray()))
  }

  /** Throws when the text was sealed with another key, under another name, or was changed. */
  @Throws(GeneralSecurityException::class)
  fun open(key: SecretKey, name: String, sealed: String): String {
    val bytes = Base64.getDecoder().decode(sealed)
    require(bytes.size > IV_BYTES)
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
    cipher.updateAAD(name.toByteArray())
    return String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
  }
}
