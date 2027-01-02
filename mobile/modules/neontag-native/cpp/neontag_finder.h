// Finds people whom the pose model misses, with boxes of a person detector (docs/design/recognition.md, step 2; ADR-0062). Plain C for Kotlin
// (JNI) and Swift. The rules are in neontag_finder_rules.h; here is the work around them for one picture, like run() in
// client/src/ar/finderEngine.ts: what the picture shows after a zoom, how often the detector runs, and the times for the tester report.
//
// Order for every picture: start, then (unless it says NT_FINDER_OFF) tile + cut + box for the tiles it asks for, look, next_crop (+ cut +
// take_crop), finish. One finder is used by one thread at a time.

#pragma once

#include <stdint.h>

#include "neontag_frame.h"

#ifdef __cplusplus
extern "C" {
#endif

/** Input sizes of the two models, px. */
#define NT_TILE_SIZE 320
#define NT_CROP_SIZE 256
/** Settings of the two models. */
#define NT_FINDER_MAX_BOXES 25
#define NT_FINDER_MIN_SCORE 0.3f
#define NT_CROP_MAX_POSES 2
#define NT_CROP_CONFIDENCE 0.2f
/** The finder is loaded after this many analysed pictures, so it never delays the first ones. */
#define NT_FINDER_AFTER 5

#define NT_FINDER_OFF (-1)

typedef struct nt_finder nt_finder;

typedef struct {
  /** In how many pictures the detector runs: every one (1), every second or third, or 0 = switched off, too slow. -1: not loaded. */
  double every;
  /** Smoothed milliseconds: a picture without the finder, one run of the detector, one closer look. */
  double pose_ms;
  double detector_ms;
  double crop_ms;
} nt_finder_stats;

nt_finder *nt_finder_create(void);
void nt_finder_destroy(nt_finder *finder);

/** Another scene: nobody is known any more. */
void nt_finder_reset(nt_finder *finder);

/**
 * Starts a picture of width x height px that shows the part (x, y, w, h) of the camera picture (0..1). base_ms: work on a picture without the
 * finder. Returns the tiles to search (1 = first, 2 = second, 0 = none), or NT_FINDER_OFF: use the skeletons as they are.
 */
int32_t nt_finder_start(nt_finder *finder, double now_ms, double base_ms, int32_t width, int32_t height, double x, double y, double w, double h);

/** Part of the picture that belongs to tile 0 or 1: x, y, width, height in px. */
void nt_finder_tile(const nt_finder *finder, int32_t tile, double out[4]);

/** A person found by the detector in a tile; corners 0..1 of the tile. */
void nt_finder_box(nt_finder *finder, int32_t tile, double x0, double y0, double x1, double y1, double score);

/** Skeletons of the pose model in the whole picture, count x 33 x (x, y, z, v). Once per picture, after the boxes. */
void nt_finder_look(nt_finder *finder, const float *landmarks, int32_t count);

/** 1 when somebody deserves a closer look; out: x, y, size of the square in px. It may reach over the edge of the picture. */
int32_t nt_finder_next_crop(nt_finder *finder, double out[3]);

/** Skeletons found in that square, 0..1 of it. Returns 1 when one is the person. */
int32_t nt_finder_take_crop(nt_finder *finder, const float *landmarks, int32_t count);

/**
 * Everybody in this picture, skeletons first. landmarks: room for NT_MAX_POSES x NT_LANDMARK_FLOATS, people: for NT_MAX_POSES.
 * search_ms: from start to look, closer_ms: from look to here. Returns the number of people.
 */
int32_t nt_finder_finish(nt_finder *finder, double now_ms, double search_ms, double closer_ms, float *landmarks, nt_person *people);

void nt_finder_get_stats(const nt_finder *finder, nt_finder_stats *out);

/**
 * Cuts the part (x, y, w, h), px, out of a picture with 4 bytes per pixel and scales it to out_width x out_height. Black where the part reaches
 * over the edge. The order of the colours does not matter, the fourth byte becomes 255. Returns 0 on invalid input.
 */
int32_t nt_cut(const uint8_t *data, int32_t width, int32_t height, int32_t row_stride, double x, double y, double w, double h, uint8_t *out,
               int32_t out_width, int32_t out_height, int32_t out_stride);

#ifdef __cplusplus
}
#endif
