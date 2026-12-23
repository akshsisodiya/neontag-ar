// Run by ResampleTest.kt on the development computer. Prints the first difference and returns 1 on failure.
#include <cstdio>
#include <cstdlib>
#include <vector>

#include "resample.h"

namespace {

constexpr int W = 320, H = 180, STRIDE = W * 4 + 32;
std::vector<uint8_t> source;

int at(int x, int y, int c) { return source[y * STRIDE + x * 4 + c]; }

/** Compares every value of a dw x dh result with 4 x the expected value (so that averages of 4 stay whole). */
template <typename Expected>
bool check(const char *name, const double (&m)[6], int dw, int dh, int tolerance, Expected expected4) {
  std::vector<uint8_t> out(dw * dh * 4);
  nt_resample_rgba(source.data(), W, H, STRIDE, m, out.data(), dw, dh);
  for (int j = 0; j < dh; j++) {
    for (int i = 0; i < dw; i++) {
      for (int c = 0; c < 4; c++) {
        const int got = out[(j * dw + i) * 4 + c], want = expected4(i, j, c);
        if (std::abs(got * 4 - want) > tolerance) {
          std::printf("%s: (%d, %d) channel %d is %d, expected %.2f\n", name, i, j, c, got, want / 4.0);
          return false;
        }
      }
    }
  }
  return true;
}

}  // namespace

int main() {
  // The last row has no padding, as in the buffers of some cameras.
  source.resize(STRIDE * (H - 1) + W * 4);
  for (int y = 0; y < H; y++) {
    for (int x = 0; x < W; x++) {
      uint8_t *p = &source[y * STRIDE + x * 4];
      p[0] = x * 255 / W;
      p[1] = y * 255 / H;
      p[2] = (x * 7 + y * 13) & 255;
      p[3] = 255;
    }
  }
  bool ok = true;
  ok &= check("copy", {0, 1, 0, 0, 0, 1}, W, H, 0, [](int i, int j, int c) { return 4 * at(i, j, c); });
  ok &= check("90 degrees", {0, 0, 1, H, -1, 0}, H, W, 0, [](int i, int j, int c) { return 4 * at(j, H - 1 - i, c); });
  ok &= check("180 degrees", {W, -1, 0, H, 0, -1}, W, H, 0,
              [](int i, int j, int c) { return 4 * at(W - 1 - i, H - 1 - j, c); });
  ok &= check("270 degrees", {W, 0, -1, 0, 1, 0}, H, W, 0, [](int i, int j, int c) { return 4 * at(W - 1 - j, i, c); });
  ok &= check("half size", {0, 2, 0, 0, 0, 2}, W / 2, H / 2, 3, [](int i, int j, int c) {
    return at(2 * i, 2 * j, c) + at(2 * i + 1, 2 * j, c) + at(2 * i, 2 * j + 1, c) + at(2 * i + 1, 2 * j + 1, c);
  });
  // Smooth ramps stay in place at any scale.
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) source[y * STRIDE + x * 4 + 2] = 128;
  ok &= check("a fifth", {0, 5, 0, 0, 0, 5}, W / 5, H / 5, 4,
              [](int i, int j, int c) { return 4 * at(5 * i + 2, 5 * j + 2, c); });
  return ok ? 0 : 1;
}
