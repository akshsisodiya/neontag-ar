package com.neontag.nativemodules

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import com.neontag.nativemodules.edges.EdgesModule
import com.neontag.nativemodules.haptics.HapticsModule
import com.neontag.nativemodules.motion.MotionModule
import com.neontag.nativemodules.signin.SignInModule
import com.neontag.nativemodules.sound.SoundModule
import com.neontag.nativemodules.storage.StorageModule
import com.neontag.nativemodules.vision.CameraPreviewManager
import com.neontag.nativemodules.vision.VisionModule

/** Registered by autolinking. */
class NeonTagNativePackage : BaseReactPackage() {

  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
      when (name) {
        VisionModule.NAME -> VisionModule(reactContext)
        StorageModule.NAME -> StorageModule(reactContext)
        HapticsModule.NAME -> HapticsModule(reactContext)
        MotionModule.NAME -> MotionModule(reactContext)
        SoundModule.NAME -> SoundModule(reactContext)
        EdgesModule.NAME -> EdgesModule(reactContext)
        SignInModule.NAME -> SignInModule(reactContext)
        else -> null
      }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider = ReactModuleInfoProvider {
    val names =
        listOf(
            VisionModule.NAME, StorageModule.NAME, HapticsModule.NAME, MotionModule.NAME, SoundModule.NAME, EdgesModule.NAME, SignInModule.NAME)
    names.associateWith { name ->
      ReactModuleInfo(
          name,
          name,
          canOverrideExistingModule = false,
          needsEagerInit = false,
          isCxxModule = false,
          isTurboModule = true,
      )
    }
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
      listOf(CameraPreviewManager())
}
