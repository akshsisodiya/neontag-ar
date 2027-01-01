package com.neontag.nativemodules.signin

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.neontag.nativemodules.spec.NativeNeonTagSignInSpec
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** The browser for signing in, and small secrets sealed with a key that never leaves the Android Keystore. */
class SignInModule(private val context: ReactApplicationContext) : NativeNeonTagSignInSpec(context) {

  private val prefs by lazy { context.getSharedPreferences("neontag.secrets", Context.MODE_PRIVATE) }

  override fun getName(): String = NAME

  override fun randomKey(): String = com.neontag.nativemodules.signin.randomKey()

  override fun challengeOf(verifier: String): String = com.neontag.nativemodules.signin.challengeOf(verifier)

  // The answer comes back as an intent for MainActivity, which React Native hands on as a Linking event.
  override fun open(url: String, scheme: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      val activity = context.currentActivity
      if (activity == null) {
        promise.reject("no_activity", "The app is not on the screen")
        return@runOnUiThread
      }
      try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(activity, Uri.parse(url))
        promise.resolve(null)
      } catch (e: ActivityNotFoundException) {
        promise.reject("no_browser", e)
      }
    }
  }

  override fun getSecret(key: String): String? {
    val sealed = prefs.getString(key, null) ?: return null
    return try {
      SecretBox.open(storedKey() ?: return null, key, sealed)
    } catch (e: Exception) {
      // The Keystore throws many kinds of exceptions. The player signs in again.
      Log.w(NAME, "A secret cannot be read: ${e.javaClass.simpleName}")
      null
    }
  }

  // commit(): the system may end the app while the browser is in front.
  override fun setSecret(key: String, value: String): Boolean =
      try {
        val sealed =
            try {
              SecretBox.seal(storedKey() ?: newKey(), key, value)
            } catch (e: Exception) {
              // A key can become useless, for example after an update of the system. What it had sealed is lost anyway.
              SecretBox.seal(newKey(), key, value)
            }
        prefs.edit().putString(key, sealed).commit()
      } catch (e: Exception) {
        Log.w(NAME, "A secret cannot be stored: ${e.javaClass.simpleName}")
        false
      }

  override fun removeSecret(key: String): Boolean = !prefs.contains(key) || prefs.edit().remove(key).commit()

  private fun storedKey(): SecretKey? = KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(KEY_ALIAS, null) as SecretKey?

  private fun newKey(): SecretKey {
    val use = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val spec =
        KeyGenParameterSpec.Builder(KEY_ALIAS, use)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
  }

  companion object {
    const val NAME = "NeonTagSignIn"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "neontag.secrets"
  }
}
