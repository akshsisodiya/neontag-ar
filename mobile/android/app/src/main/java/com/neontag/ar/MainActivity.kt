package com.neontag.ar

import android.os.Bundle
import android.view.WindowManager
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /** A phone that falls asleep in the lobby or in a match loses its connection and then its place in the room. */
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "NeonTag"

  /**
   * Returns the instance of the [ReactActivityDelegate]. It hands the app's version to App.tsx.
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      object : DefaultReactActivityDelegate(this, mainComponentName) {
        override fun getLaunchOptions(): Bundle =
            Bundle().apply {
              putString("versionName", BuildConfig.VERSION_NAME)
              putInt("versionCode", BuildConfig.VERSION_CODE)
            }
      }
}
