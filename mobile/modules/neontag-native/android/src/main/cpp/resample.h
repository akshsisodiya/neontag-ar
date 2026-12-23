// Camera buffer -> detector input: rotate, crop and scale down RGBA pixels in one pass.
#pragma once

#include <stdint.h>

/**
 * For the target pixel (i, j) the source position is x = m[0] + m[1] (i + 0.5) + m[2] (j + 0.5),
 * y = m[3] + m[4] (i + 0.5) + m[5] (j + 0.5), pixel centres at +0.5 (FrameGeometry.toBuffer). Bilinear, averaging more
 * samples when scaling down by more than 2, so that small people do not flicker. The target has no row padding.
 */
void nt_resample_rgba(const uint8_t *src, int32_t src_width, int32_t src_height, int32_t src_stride, const double m[6],
                      uint8_t *dst, int32_t dst_width, int32_t dst_height);
