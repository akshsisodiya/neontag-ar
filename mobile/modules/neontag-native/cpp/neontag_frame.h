// Result of one analysed camera frame, written by both platforms and read by mobile/src/vision/frameBuffer.ts.
// Plain C so that Kotlin (JNI), Swift and the host test (mobile/__tests__/nativeFrame.test.ts) use the same code.
//
// Layout (little endian, as on every supported CPU):
//   NT_HEADER_VALUES x float64: version, generation, captureMs, width, height, cropX, cropY, cropW, cropH,
//                               inferenceMs, delegate (0 CPU, 1 GPU), then of the person finder: every (-1 = not loaded), poseMs,
//                               detectorMs, cropMs (nt_finder_stats in neontag_finder.h); poseCount
//   poseCount x NT_POSE_FLOATS x float32: 33 x (x, y, z, v), descriptor kind (NT_DESCRIPTOR_*), 56 descriptor bins,
//                                         light at the person (0..1, -1 = not known), how the person was found (NT_FOUND_*), their box
//                                         x, y, w, h (width 0 = none), then 72 bytes of outfit (all zero = none)
// Landmarks are relative to the analysed crop, as MediaPipe returns them; JS maps them to the full frame. Boxes are 0..1 of the full frame.

#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define NT_LAYOUT_VERSION 3
#define NT_HEADER_VALUES 16
#define NT_NUM_LANDMARKS 33
#define NT_LANDMARK_FLOATS (NT_NUM_LANDMARKS * 4)
#define NT_DESCRIPTOR_LENGTH 56
#define NT_OUTFIT_BYTES 72
#define NT_POSE_FLOATS (NT_LANDMARK_FLOATS + 1 + NT_DESCRIPTOR_LENGTH + 1 + 5 + NT_OUTFIT_BYTES / 4)
#define NT_MAX_POSES 8
#define NT_FRAME_CAPACITY (NT_HEADER_VALUES * 8 + NT_MAX_POSES * NT_POSE_FLOATS * 4)

#define NT_DESCRIPTOR_NONE 0
#define NT_DESCRIPTOR_FULL 1
#define NT_DESCRIPTOR_PARTIAL 2

/** By the pose model in the whole picture / in a closer look / only as a box: then the body is guessed. */
#define NT_FOUND_SKELETON 0
#define NT_FOUND_CROP 1
#define NT_FOUND_BOX 2

typedef struct {
  double generation;
  /** Capture time on the clock of NeonTagVision.nowMs(). */
  double capture_ms;
  /** Upright camera frame, px. */
  double width;
  double height;
  /** Analysed region, normalized to the upright frame. */
  double crop_x;
  double crop_y;
  double crop_w;
  double crop_h;
  double inference_ms;
  /** 0 = CPU, 1 = GPU. */
  double delegate;
  /** Person finder (nt_finder_stats); every = -1 when it is not loaded. */
  double finder_every;
  double finder_pose_ms;
  double finder_detector_ms;
  double finder_crop_ms;
} nt_frame_header;

/** What the person finder says about one person. Only float32, so that Kotlin can hand over a plain array. */
typedef struct {
  /** NT_FOUND_* */
  float found_by;
  /** 1 = the clothes can be read at the landmarks. */
  float readable;
  /** 0..1 of the analysed picture. */
  float x;
  float y;
  float w;
  float h;
} nt_person;

/** The exact picture the detector analysed (upright, cropped, scaled). 8-bit channels, any order. */
typedef struct {
  const uint8_t *data;
  int32_t width;
  int32_t height;
  /** Bytes from one row to the next, and from one pixel to the next. */
  int32_t row_stride;
  int32_t pixel_stride;
  /** Byte offsets of the channels inside a pixel (RGBA: 0 1 2, BGRA: 2 1 0). */
  int32_t red;
  int32_t green;
  int32_t blue;
} nt_image;

/**
 * Outfit descriptor of one person, a port of computeDescriptor + isPartialView in client/src/ar/descriptor.ts.
 * landmarks: 33 x (x, y, z, v) relative to the image. Returns NT_DESCRIPTOR_*; `out` (56 values) is zeroed for NONE.
 */
int nt_descriptor(const nt_image *image, const float *landmarks, float *out);

/** 1 when the fields of the image fit together. */
int nt_valid_image(const nt_image *image);

/**
 * Newer outfit description of one person (neontag_outfit.cpp), a port of describeOutfit in client/src/ar/outfit.ts. Returns the number of
 * body areas that could be read; `out` (NT_OUTFIT_BYTES) is zeroed for the others.
 */
int nt_outfit(const nt_image *image, const float *landmarks, uint8_t *out);

/** pictureLight of outfit.ts: 0..1, or -1 without a usable body. */
float nt_light(const nt_image *image, const float *landmarks);

/**
 * Writes a whole frame. landmarks: pose_count x 33 x (x, y, z, v), v = min(visibility, presence) with a missing score
 * counted as 1, clamped to [0, 1]. people: one per pose, or NULL when the person finder did not run. image may be NULL (no
 * descriptors). Returns the bytes written, 0 when `capacity` is too small or an argument is invalid. pose_count above
 * NT_MAX_POSES is cut.
 */
size_t nt_write_frame(uint8_t *target, size_t capacity, const nt_frame_header *header, const float *landmarks,
                      int32_t pose_count, const nt_person *people, const nt_image *image);

#ifdef __cplusplus
}
#endif
