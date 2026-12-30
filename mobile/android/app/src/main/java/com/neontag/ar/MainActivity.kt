package com.neontag.ar

import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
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
   * The game uses the whole screen: a swipe from the edge shows the system's bars for a moment. The system brings them back after a
   * dialog, the keyboard or another app, so they are hidden each time the window has the focus again.
   */
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (!hasFocus) return
    WindowCompat.getInsetsController(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
      hide(WindowInsetsCompat.Type.systemBars())
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      // With this flag older systems keep the place of the hidden bars free.
      @Suppress("DEPRECATION")
      window.decorView.systemUiVisibility = window.decorView.systemUiVisibility and View.SYSTEM_UI_FLAG_LAYOUT_STABLE.inv()
    }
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
