package com.neontag.nativemodules.signin

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

private val base64Url = Base64.getUrlEncoder().withoutPadding()

/** 32 random bytes, 43 characters (isKey in shared/account.ts). */
internal fun randomKey(random: SecureRandom = SecureRandom()): String =
    base64Url.encodeToString(ByteArray(32).also(random::nextBytes))

/** What the server gets before the verifier itself (PKCE, S256). */
internal fun challengeOf(verifier: String): String =
    base64Url.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
