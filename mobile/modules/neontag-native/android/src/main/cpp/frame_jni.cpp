#include <jni.h>

#include "neontag_frame.h"

// FrameWriter.write(): see FrameWriter.kt. Every buffer is a direct ByteBuffer.
extern "C" JNIEXPORT jint JNICALL Java_com_neontag_nativemodules_vision_FrameWriter_nativeWrite(
    JNIEnv *env, jclass, jobject target, jdoubleArray header, jfloatArray landmarks, jint poseCount, jfloatArray people,
    jobject pixels, jint width, jint height, jint rowStride, jint pixelStride, jint red, jint green, jint blue) {
  auto *out = static_cast<uint8_t *>(env->GetDirectBufferAddress(target));
  const jlong capacity = env->GetDirectBufferCapacity(target);
  nt_frame_header head;
  static_assert(sizeof(head) == 14 * sizeof(double), "header fields");
  if (!out || capacity <= 0 || poseCount < 0 || env->GetArrayLength(header) != 14 ||
      env->GetArrayLength(landmarks) < poseCount * NT_LANDMARK_FLOATS) {
    return 0;
  }
  env->GetDoubleArrayRegion(header, 0, 14, reinterpret_cast<jdouble *>(&head));

  // More than NT_MAX_POSES are not written.
  nt_person found[NT_MAX_POSES];
  static_assert(sizeof(nt_person) == 6 * sizeof(float), "fields of a person");
  if (people) {
    const jint count = poseCount < NT_MAX_POSES ? poseCount : NT_MAX_POSES;
    if (env->GetArrayLength(people) < count * 6) return 0;
    env->GetFloatArrayRegion(people, 0, count * 6, reinterpret_cast<jfloat *>(found));
  }

  nt_image image{};
  const nt_image *imagePtr = nullptr;
  if (pixels) {
    image.data = static_cast<const uint8_t *>(env->GetDirectBufferAddress(pixels));
    image.width = width;
    image.height = height;
    image.row_stride = rowStride;
    image.pixel_stride = pixelStride;
    image.red = red;
    image.green = green;
    image.blue = blue;
    // The last row may end without its padding.
    const jlong needed = static_cast<jlong>(rowStride) * (height - 1) + static_cast<jlong>(width) * pixelStride;
    if (image.data && env->GetDirectBufferCapacity(pixels) >= needed) imagePtr = &image;
  }
  jfloat *lms = env->GetFloatArrayElements(landmarks, nullptr);
  if (!lms) return 0;
  const size_t n = nt_write_frame(out, static_cast<size_t>(capacity), &head, lms, poseCount, people ? found : nullptr, imagePtr);
  env->ReleaseFloatArrayElements(landmarks, lms, JNI_ABORT);
  return static_cast<jint>(n);
}
