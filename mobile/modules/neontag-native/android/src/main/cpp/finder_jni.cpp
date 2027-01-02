#include <jni.h>

#include "neontag_finder.h"

// NativeFinder and PictureCut: see PersonFinder.kt. Every buffer is a direct ByteBuffer, `handle` is an nt_finder.

namespace {

nt_finder *finder(jlong handle) { return reinterpret_cast<nt_finder *>(handle); }

/** Skeletons of a Java array; `count` is cut to what it holds. */
class Landmarks {
 public:
  Landmarks(JNIEnv *env, jfloatArray array, jint count) : env_(env), array_(array), values_(env->GetFloatArrayElements(array, nullptr)) {
    const jint room = env->GetArrayLength(array) / NT_LANDMARK_FLOATS;
    count_ = !values_ || count < 0 ? 0 : count < room ? count : room;
  }
  ~Landmarks() {
    if (values_) env_->ReleaseFloatArrayElements(array_, values_, JNI_ABORT);
  }
  Landmarks(const Landmarks &) = delete;
  Landmarks &operator=(const Landmarks &) = delete;
  const float *values() const { return values_; }
  jint count() const { return count_; }

 private:
  JNIEnv *env_;
  jfloatArray array_;
  jfloat *values_;
  jint count_;
};

}  // namespace

#define NT_JNI(type, name) extern "C" JNIEXPORT type JNICALL Java_com_neontag_nativemodules_vision_##name

NT_JNI(jlong, NativeFinder_nativeCreate)(JNIEnv *, jclass) { return reinterpret_cast<jlong>(nt_finder_create()); }

NT_JNI(void, NativeFinder_nativeDestroy)(JNIEnv *, jclass, jlong handle) { nt_finder_destroy(finder(handle)); }

NT_JNI(void, NativeFinder_nativeReset)(JNIEnv *, jclass, jlong handle) { nt_finder_reset(finder(handle)); }

NT_JNI(jint, NativeFinder_nativeStart)(JNIEnv *, jclass, jlong handle, jdouble nowMs, jdouble baseMs, jint width, jint height, jdouble x, jdouble y,
                                       jdouble w, jdouble h) {
  return nt_finder_start(finder(handle), nowMs, baseMs, width, height, x, y, w, h);
}

NT_JNI(void, NativeFinder_nativeTile)(JNIEnv *env, jclass, jlong handle, jint tile, jdoubleArray out) {
  double part[4];
  nt_finder_tile(finder(handle), tile, part);
  env->SetDoubleArrayRegion(out, 0, 4, part);
}

NT_JNI(void, NativeFinder_nativeBox)(JNIEnv *, jclass, jlong handle, jint tile, jdouble x0, jdouble y0, jdouble x1, jdouble y1, jdouble score) {
  nt_finder_box(finder(handle), tile, x0, y0, x1, y1, score);
}

NT_JNI(void, NativeFinder_nativeLook)(JNIEnv *env, jclass, jlong handle, jfloatArray landmarks, jint count) {
  const Landmarks l(env, landmarks, count);
  nt_finder_look(finder(handle), l.values(), l.count());
}

/** out: x, y, width, height, like nativeTile. */
NT_JNI(jboolean, NativeFinder_nativeNextCrop)(JNIEnv *env, jclass, jlong handle, jdoubleArray out) {
  double at[3];
  if (!nt_finder_next_crop(finder(handle), at)) return JNI_FALSE;
  const double part[4] = {at[0], at[1], at[2], at[2]};
  env->SetDoubleArrayRegion(out, 0, 4, part);
  return JNI_TRUE;
}

NT_JNI(void, NativeFinder_nativeTakeCrop)(JNIEnv *env, jclass, jlong handle, jfloatArray landmarks, jint count) {
  const Landmarks l(env, landmarks, count);
  nt_finder_take_crop(finder(handle), l.values(), l.count());
}

NT_JNI(jint, NativeFinder_nativeFinish)(JNIEnv *env, jclass, jlong handle, jdouble nowMs, jdouble searchMs, jdouble closerMs, jfloatArray landmarks,
                                        jfloatArray people) {
  static_assert(sizeof(nt_person) == 6 * sizeof(float), "fields of a person");
  float values[NT_MAX_POSES * NT_LANDMARK_FLOATS];
  nt_person found[NT_MAX_POSES];
  const jint count = nt_finder_finish(finder(handle), nowMs, searchMs, closerMs, values, found);
  env->SetFloatArrayRegion(landmarks, 0, count * NT_LANDMARK_FLOATS, values);
  env->SetFloatArrayRegion(people, 0, count * 6, reinterpret_cast<const jfloat *>(found));
  return count;
}

NT_JNI(void, NativeFinder_nativeStats)(JNIEnv *env, jclass, jlong handle, jdoubleArray out) {
  static_assert(sizeof(nt_finder_stats) == 4 * sizeof(double), "fields of the statistics");
  nt_finder_stats stats;
  nt_finder_get_stats(finder(handle), &stats);
  env->SetDoubleArrayRegion(out, 0, 4, reinterpret_cast<const jdouble *>(&stats));
}

NT_JNI(jboolean, PictureCut_nativeCut)(JNIEnv *env, jclass, jobject picture, jint width, jint height, jint rowStride, jdouble x, jdouble y, jdouble w,
                                       jdouble h, jobject target, jint targetWidth, jint targetHeight) {
  const auto *from = static_cast<const uint8_t *>(env->GetDirectBufferAddress(picture));
  auto *to = static_cast<uint8_t *>(env->GetDirectBufferAddress(target));
  if (!from || !to || width <= 0 || height <= 0 || targetWidth <= 0 || targetHeight <= 0) return JNI_FALSE;
  const jlong needed = static_cast<jlong>(rowStride) * (height - 1) + static_cast<jlong>(width) * 4;
  if (env->GetDirectBufferCapacity(picture) < needed || env->GetDirectBufferCapacity(target) < static_cast<jlong>(targetWidth) * targetHeight * 4) {
    return JNI_FALSE;
  }
  return nt_cut(from, width, height, rowStride, x, y, w, h, to, targetWidth, targetHeight, targetWidth * 4) ? JNI_TRUE : JNI_FALSE;
}
