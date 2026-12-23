package com.neontag.nativemodules.vision

import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.widget.FrameLayout
import androidx.camera.core.Preview
import androidx.camera.view.PreviewView

/** Shows the running camera like CSS `object-fit: cover`, scaled by [zoom] around the centre; the front camera mirrored. */
class CameraPreviewView(context: Context) : FrameLayout(context) {

  private val camera =
      PreviewView(context).apply {
        // A TextureView: only that can be scaled, clipped and covered by React views reliably.
        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        scaleType = PreviewView.ScaleType.FILL_CENTER
        setBackgroundColor(Color.BLACK)
      }

  val surfaceProvider: Preview.SurfaceProvider
    get() = camera.surfaceProvider

  var zoom: Float = 1f
    set(value) {
      if (field == value) return
      field = value
      // The pivot of a view is its centre. Only the compositor works: no layout, no new camera stream.
      camera.scaleX = value
      camera.scaleY = value
    }

  init {
    setBackgroundColor(Color.BLACK)
    addView(camera, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    // React Native's parents do not clip: keep the zoomed picture inside this view.
    clipBounds = Rect(0, 0, w, h)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    VisionController.get(context).attachPreview(this)
  }

  override fun onDetachedFromWindow() {
    VisionController.get(context).detachPreview(this)
    super.onDetachedFromWindow()
  }

  // React Native lays this view out itself and ignores requestLayout() of native children: do it here.
  override fun requestLayout() {
    super.requestLayout()
    @Suppress("SENSELESS_COMPARISON") // called by the super constructor, before the field exists
    if (relayout != null) post(relayout)
  }

  private val relayout: Runnable = Runnable {
    measure(
        MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
    layout(left, top, right, bottom)
  }
}
