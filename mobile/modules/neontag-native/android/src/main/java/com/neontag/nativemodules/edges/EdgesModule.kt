package com.neontag.nativemodules.edges

import android.graphics.Rect
import android.os.Build
import android.view.View
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.UiThreadUtil
import com.neontag.nativemodules.spec.NativeNeonTagEdgesSpec

/** Parts of the side edges where the back gesture does not start, while the player holds the phone there. */
class EdgesModule(private val context: ReactApplicationContext) : NativeNeonTagEdgesSpec(context) {

  override fun getName(): String = NAME

  override fun protect(places: ReadableArray) {
    val density = context.resources.displayMetrics.density
    val px = IntArray(places.size()) { Math.round(places.getDouble(it) * density).toInt() }
    exclude(List(px.size / 4) { i -> Rect(px[4 * i], px[4 * i + 1], px[4 * i] + px[4 * i + 2], px[4 * i + 1] + px[4 * i + 3]) })
  }

  override fun invalidate() {
    exclude(emptyList())
    super.invalidate()
  }

  private fun exclude(rects: List<Rect>) {
    UiThreadUtil.runOnUiThread {
      // Older versions have no back gesture of their own.
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return@runOnUiThread
      // React Native's root view fills this one.
      context.currentActivity?.findViewById<View>(android.R.id.content)?.systemGestureExclusionRects = rects
    }
  }

  companion object {
    const val NAME = "NeonTagEdges"
  }
}
