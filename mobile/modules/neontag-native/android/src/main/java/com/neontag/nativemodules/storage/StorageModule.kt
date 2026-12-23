package com.neontag.nativemodules.storage

import android.content.Context
import com.facebook.react.bridge.ReactApplicationContext
import com.neontag.nativemodules.spec.NativeNeonTagStorageSpec

/** Synchronous key-value store in the app's private SharedPreferences (never backed up: allowBackup is off). */
class StorageModule(context: ReactApplicationContext) : NativeNeonTagStorageSpec(context) {

  private val prefs by lazy { context.getSharedPreferences("neontag", Context.MODE_PRIVATE) }

  override fun getName(): String = NAME

  override fun getItem(key: String): String? = prefs.getString(key, null)

  // apply(): readers see the value at once, the file is written in the background and flushed when the app is paused.
  override fun setItem(key: String, value: String): Boolean {
    prefs.edit().putString(key, value).apply()
    return true
  }

  override fun removeItem(key: String): Boolean {
    prefs.edit().remove(key).apply()
    return true
  }

  companion object {
    const val NAME = "NeonTagStorage"
  }
}
