package com.neontag.nativemodules.vision

import com.facebook.react.uimanager.SimpleViewManager
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewManagerDelegate
import com.facebook.react.viewmanagers.NeonTagCameraPreviewManagerDelegate
import com.facebook.react.viewmanagers.NeonTagCameraPreviewManagerInterface

class CameraPreviewManager : SimpleViewManager<CameraPreviewView>(), NeonTagCameraPreviewManagerInterface<CameraPreviewView> {

  private val delegate = NeonTagCameraPreviewManagerDelegate(this)

  override fun getDelegate(): ViewManagerDelegate<CameraPreviewView> = delegate

  override fun getName(): String = "NeonTagCameraPreview"

  override fun createViewInstance(context: ThemedReactContext): CameraPreviewView = CameraPreviewView(context)

  override fun setZoom(view: CameraPreviewView, value: Float) {
    view.zoom = if (value.isFinite() && value >= 1f) value else 1f
  }
}
