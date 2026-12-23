#include "resample.h"

#include <algorithm>
#include <cmath>

namespace {

constexpr int kBits = 24;
constexpr int64_t kOne = int64_t{1} << kBits;

int64_t fixed(double v) { return static_cast<int64_t>(std::llround(v * static_cast<double>(kOne))); }

/** Splits a position into its left/top pixel and an 8-bit weight for the next one; the border is repeated. */
inline void split(int64_t pos, int32_t size, int32_t &i0, int32_t &i1, uint32_t &w) {
  const int64_t max = static_cast<int64_t>(size - 1) << kBits;
  // Rounded to the resolution of the weight.
  pos = std::clamp<int64_t>(pos + (int64_t{1} << (kBits - 9)), 0, max);
  i0 = static_cast<int32_t>(pos >> kBits);
  i1 = std::min(i0 + 1, size - 1);
  w = static_cast<uint32_t>((pos >> (kBits - 8)) & 0xff);
}

}  // namespace

void nt_resample_rgba(const uint8_t *src, int32_t src_width, int32_t src_height, int32_t src_stride, const double m[6],
                      uint8_t *dst, int32_t dst_width, int32_t dst_height) {
  // One bilinear sample covers two source pixels.
  const double step = std::max(std::hypot(m[1], m[4]), std::hypot(m[2], m[5]));
  const int32_t taps = std::max(1, static_cast<int32_t>(std::ceil(step / 2 - 1e-9)));
  const uint32_t samples = static_cast<uint32_t>(taps * taps);
  // Sample positions are odd multiples of half a tap, which keeps the loop in integers.
  const int64_t x_start = fixed(m[0] - 0.5), x_i = fixed(m[1] / (2 * taps)), x_j = fixed(m[2] / (2 * taps));
  const int64_t y_start = fixed(m[3] - 0.5), y_i = fixed(m[4] / (2 * taps)), y_j = fixed(m[5] / (2 * taps));

  for (int32_t j = 0; j < dst_height; j++) {
    uint8_t *out = dst + static_cast<int64_t>(j) * dst_width * 4;
    for (int32_t i = 0; i < dst_width; i++, out += 4) {
      uint32_t sum[4] = {0, 0, 0, 0};
      for (int32_t tj = 0; tj < taps; tj++) {
        const int64_t v = 2 * (static_cast<int64_t>(j) * taps + tj) + 1;
        for (int32_t ti = 0; ti < taps; ti++) {
          const int64_t u = 2 * (static_cast<int64_t>(i) * taps + ti) + 1;
          int32_t x0, x1, y0, y1;
          uint32_t wx, wy;
          split(x_start + x_i * u + x_j * v, src_width, x0, x1, wx);
          split(y_start + y_i * u + y_j * v, src_height, y0, y1, wy);
          const uint8_t *top = src + static_cast<int64_t>(y0) * src_stride;
          const uint8_t *bottom = src + static_cast<int64_t>(y1) * src_stride;
          for (int c = 0; c < 4; c++) {
            const uint32_t a = top[x0 * 4 + c] * (256 - wx) + top[x1 * 4 + c] * wx;
            const uint32_t b = bottom[x0 * 4 + c] * (256 - wx) + bottom[x1 * 4 + c] * wx;
            sum[c] += (a * (256 - wy) + b * wy + (1u << 15)) >> 16;
          }
        }
      }
      for (int c = 0; c < 4; c++) out[c] = static_cast<uint8_t>((sum[c] + samples / 2) / samples);
    }
  }
}
