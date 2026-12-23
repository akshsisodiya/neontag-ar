#include <jni.h>

#include "resample.h"

// Resampler.resample(): see Resampler.kt. Both buffers are direct.
extern "C" JNIEXPORT jboolean JNICALL Java_com_neontag_nativemodules_vision_Resampler_nativeResample(
    JNIEnv *env, jclass, jobject source, jint sourceWidth, jint sourceHeight, jint sourceStride, jdoubleArray toSource,
    jobject target, jint targetWidth, jint targetHeight) {
  const auto *src = static_cast<const uint8_t *>(env->GetDirectBufferAddress(source));
  auto *dst = static_cast<uint8_t *>(env->GetDirectBufferAddress(target));
  if (!src || !dst || sourceWidth <= 0 || sourceHeight <= 0 || targetWidth <= 0 || targetHeight <= 0 ||
      sourceStride < sourceWidth * 4 || env->GetArrayLength(toSource) != 6) {
    return JNI_FALSE;
  }
  // The last row may end without its padding.
  const jlong needed = static_cast<jlong>(sourceStride) * (sourceHeight - 1) + static_cast<jlong>(sourceWidth) * 4;
  if (env->GetDirectBufferCapacity(source) < needed ||
      env->GetDirectBufferCapacity(target) < static_cast<jlong>(targetWidth) * targetHeight * 4) {
    return JNI_FALSE;
  }
  jdouble m[6];
  env->GetDoubleArrayRegion(toSource, 0, 6, m);
  nt_resample_rgba(src, sourceWidth, sourceHeight, sourceStride, m, dst, targetWidth, targetHeight);
  return JNI_TRUE;
}
