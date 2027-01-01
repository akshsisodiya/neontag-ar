// Port of describeOutfit() and pictureLight() in client/src/ar/outfit.ts. Phones compare each other's descriptions, so the bytes must not differ: change both
// files together. mobile/__tests__/nativeFrame.test.ts runs both on the same pictures.
// Build with -ffp-contract=off: a fused multiply-add rounds differently from JavaScript.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>

#include "neontag_frame.h"

namespace {

constexpr int kAreas = 6;
constexpr int kColours = 3;
constexpr int kAreaBytes = kColours * 4;
static_assert(kAreas * kAreaBytes == NT_OUTFIT_BYTES, "outfit length");
constexpr int kRounds = 5;
constexpr double kMinCells = 1.5;
constexpr int kMinPixels = 5;
constexpr double kShoulderMinV = 0.5;
constexpr double kJointMinV = 0.3;
constexpr double kMinTorso = 6;
/** The largest area has 48 (a third of the torso). */
constexpr int kMaxCells = 64;

enum Landmark { kShoulder = 11, kElbow = 13, kWrist = 15, kHip = 23, kKnee = 25, kAnkle = 27 };

struct P2 {
  double x;
  double y;
};

struct Cell {
  double rgb[3];
  double lab[3];
};

struct Area {
  Cell cells[kMaxCells];
  int n;
};

const std::array<double, 256> kLinear = [] {
  std::array<double, 256> t{};
  for (int i = 0; i < 256; i++) t[i] = std::pow(i / 255.0, 2.2);
  return t;
}();

double linear(double v) { return kLinear[static_cast<int>(v + 0.5)]; }

double curve(double t) { return t > 0.008856 ? std::cbrt(t) : 7.787 * t + 16.0 / 116; }

/** Middle of the shoulders, axis to the hips and its length, widths at the shoulders and at the hips, px. */
struct Torso {
  double x, y, ax, ay, length, top, bottom, hips;
};

P2 at(const float *lms, int i, const nt_image &img) { return {lms[i * 4] * static_cast<double>(img.width), lms[i * 4 + 1] * static_cast<double>(img.height)}; }
double trust(const float *lms, int i) { return lms[i * 4 + 3]; }

/** False when the shoulders are uncertain or the person is too small. */
bool measureTorso(const nt_image &img, const float *lms, Torso &out) {
  if (!(trust(lms, kShoulder) >= kShoulderMinV && trust(lms, kShoulder + 1) >= kShoulderMinV)) return false;
  const P2 ls = at(lms, kShoulder, img);
  const P2 rs = at(lms, kShoulder + 1, img);
  const P2 lh = at(lms, kHip, img);
  const P2 rh = at(lms, kHip + 1, img);
  out.x = (ls.x + rs.x) / 2;
  out.y = (ls.y + rs.y) / 2;
  out.ax = (lh.x + rh.x) / 2 - out.x;
  out.ay = (lh.y + rh.y) / 2 - out.y;
  out.length = std::sqrt(out.ax * out.ax + out.ay * out.ay);
  if (!(out.length >= kMinTorso && std::isfinite(out.length))) return false;
  const double nx = -out.ay / out.length;
  const double ny = out.ax / out.length;
  out.hips = std::fabs((rh.x - lh.x) * nx + (rh.y - lh.y) * ny);
  out.top = std::max(std::fabs((rs.x - ls.x) * nx + (rs.y - ls.y) * ny) * 1.05, 0.42 * out.length);
  out.bottom = std::max({out.hips * 1.55, 0.42 * out.length, 0.75 * out.top});
  return true;
}

/** Averages 3 x 3 pixels spread over the cell at (cx, cy); a and b = steps to the next cells. */
void addCell(const nt_image &img, double cx, double cy, P2 a, P2 b, Area &out) {
  double sum[3] = {};
  int n = 0;
  for (int i = -1; i <= 1; i++) {
    for (int j = -1; j <= 1; j++) {
      const double x = cx + (a.x * i + b.x * j) / 3;
      const double y = cy + (a.y * i + b.y * j) / 3;
      if (!(x >= 0 && x < img.width && y >= 0 && y < img.height)) continue;
      const uint8_t *p = img.data + static_cast<ptrdiff_t>(y) * img.row_stride + static_cast<ptrdiff_t>(x) * img.pixel_stride;
      sum[0] += p[img.red];
      sum[1] += p[img.green];
      sum[2] += p[img.blue];
      n++;
    }
  }
  if (n < kMinPixels || out.n >= kMaxCells) return;
  Cell &c = out.cells[out.n++];
  for (int k = 0; k < 3; k++) c.rgb[k] = sum[k] / n;
  const double r = linear(c.rgb[0]);
  const double g = linear(c.rgb[1]);
  const double bl = linear(c.rgb[2]);
  const double x = curve((0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.9505);
  const double y = curve(0.2126 * r + 0.7152 * g + 0.0722 * bl);
  const double z = curve((0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.089);
  c.lab[0] = 116 * y - 16;
  c.lab[1] = 500 * (x - y);
  c.lab[2] = 200 * (y - z);
}

/** Rows x columns of cells along a limb from a to b, between t0 and t1 of its length. The first `from` rows are left out. */
void addLimb(const nt_image &img, P2 a, P2 b, double half, int rows, int cols, double t0, double t1, int from, Area &out) {
  const double dx = b.x - a.x;
  const double dy = b.y - a.y;
  const double l = std::sqrt(dx * dx + dy * dy) + 1e-6;
  const double nx = -dy / l;
  const double ny = dx / l;
  const double dt = (t1 - t0) / (rows - 1);
  const double ds = half * 1.2 / (cols - 1);
  for (int i = from; i < rows; i++) {
    const double t = t0 + dt * i;
    for (int j = 0; j < cols; j++) {
      const double s = (-1 + 2.0 * j / (cols - 1)) * 0.6 * half;
      addCell(img, a.x + dx * t + nx * s, a.y + dy * t + ny * s, {dx * dt, dy * dt}, {nx * ds, ny * ds}, out);
    }
  }
}

/** k-means over the cells of one area, started from the dark, middle and light cells. False when there is too little of it. */
bool sortColours(Area &area, uint8_t *out) {
  const int n = area.n;
  if (n <= kMinCells) return false;
  // By brightness; equal ones stay in order.
  const Cell *order[kMaxCells];
  for (int i = 0; i < n; i++) {
    const Cell *c = &area.cells[i];
    int j = i;
    for (; j > 0 && order[j - 1]->lab[0] > c->lab[0]; j--) order[j] = order[j - 1];
    order[j] = c;
  }
  double centre[kColours][3];
  for (int k = 0; k < kColours; k++) {
    const int i = std::min(n - 1, static_cast<int>((k + 0.5) / kColours * n));
    std::copy(order[i]->lab, order[i]->lab + 3, centre[k]);
  }
  int cluster[kMaxCells];
  double sum[kColours][3];
  int count[kColours];
  for (int round = 0; round < kRounds; round++) {
    std::memset(sum, 0, sizeof(sum));
    std::memset(count, 0, sizeof(count));
    for (int i = 0; i < n; i++) {
      const double *v = order[i]->lab;
      int best = 0;
      double bestD = 1e18;
      for (int k = 0; k < kColours; k++) {
        const double x = v[0] - centre[k][0];
        const double y = v[1] - centre[k][1];
        const double z = v[2] - centre[k][2];
        const double d = x * x + y * y + z * z;
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      cluster[i] = best;
      for (int j = 0; j < 3; j++) sum[best][j] += v[j];
      count[best]++;
    }
    for (int k = 0; k < kColours; k++) {
      if (count[k] > 0) for (int j = 0; j < 3; j++) centre[k][j] = sum[k][j] / count[k];
    }
  }
  std::memset(sum, 0, sizeof(sum));
  for (int i = 0; i < n; i++) for (int j = 0; j < 3; j++) sum[cluster[i]][j] += order[i]->rgb[j];
  for (int k = 0; k < kColours; k++) {
    if (count[k] == 0) continue;
    for (int j = 0; j < 3; j++) out[k * 4 + j] = static_cast<uint8_t>(sum[k][j] / count[k] + 0.5);
    out[k * 4 + 3] = static_cast<uint8_t>(static_cast<double>(count[k]) / n * 255 + 0.5);
  }
  return true;
}

}  // namespace

int nt_outfit(const nt_image *image, const float *landmarks, uint8_t *out) {
  if (!out) return 0;
  std::memset(out, 0, NT_OUTFIT_BYTES);
  if (!landmarks || !nt_valid_image(image)) return 0;
  const nt_image &img = *image;
  Torso t;
  if (!measureTorso(img, landmarks, t)) return 0;
  const double nx = -t.ay / t.length;
  const double ny = t.ax / t.length;

  Area areas[kAreas];
  for (Area &a : areas) a.n = 0;
  constexpr int kTorsoCells = 12;
  constexpr double dt = 1.05 / 13;
  constexpr double ds = 1.2 / 11;
  for (int j = 0; j < kTorsoCells; j++) {
    const double d = dt * j;
    const double width = t.top * (1 - d) + t.bottom * d;
    for (int i = 0; i < kTorsoCells; i++) {
      const double s = (-0.1 + ds * i - 0.5) * width;
      addCell(img, t.x + t.ax * d + nx * s, t.y + t.ay * d + ny * s, {t.ax * dt, t.ay * dt}, {nx * ds * t.top, ny * ds * t.top}, areas[j >> 2]);
    }
  }
  const double leg = std::max(0.17 * t.length, 0.3 * t.hips);
  for (int side = 0; side < 2; side++) {
    const P2 elbow = at(landmarks, kElbow + side, img);
    const P2 knee = at(landmarks, kKnee + side, img);
    addLimb(img, at(landmarks, kShoulder + side, img), elbow, 0.13 * t.length, 5, 2, 0.1, 0.9, 0, areas[3]);
    addLimb(img, elbow, at(landmarks, kWrist + side, img), 0.11 * t.length, 4, 2, 0.1, 0.8, 0, areas[3]);
    if (!(trust(landmarks, kKnee + side) >= kJointMinV)) continue;
    addLimb(img, at(landmarks, kHip + side, img), knee, leg, 7, 3, 0.12, 0.92, 1, areas[4]);
    if (trust(landmarks, kAnkle + side) >= kJointMinV) addLimb(img, knee, at(landmarks, kAnkle + side, img), leg * 0.75, 5, 3, 0.1, 0.85, 0, areas[5]);
  }
  int read = 0;
  for (int i = 0; i < kAreas; i++) read += sortColours(areas[i], out + i * kAreaBytes);
  return read;
}

float nt_light(const nt_image *image, const float *landmarks) {
  if (!landmarks || !nt_valid_image(image)) return -1;
  const nt_image &img = *image;
  Torso t;
  if (!measureTorso(img, landmarks, t)) return -1;
  double x0 = INFINITY;
  double y0 = INFINITY;
  double x1 = -INFINITY;
  double y1 = -INFINITY;
  for (const int first : {kShoulder, kElbow, kWrist, kHip, kKnee, kAnkle}) {
    for (int i = first; i <= first + 1; i++) {
      if (i >= kKnee && !(trust(landmarks, i) >= kJointMinV)) continue;
      const P2 p = at(landmarks, i, img);
      if (!std::isfinite(p.x) || !std::isfinite(p.y)) continue;
      x0 = std::min(x0, p.x);
      y0 = std::min(y0, p.y);
      x1 = std::max(x1, p.x);
      y1 = std::max(y1, p.y);
    }
  }
  const double pad = std::max({0.65 * std::max(t.top, t.bottom), 0.17 * t.length, 0.3 * t.hips}) + 2;
  // Clamped before the conversion: landmarks can lie far outside.
  const double left = std::max(0.0, std::floor(x0 - pad));
  const double upper = std::max(0.0, std::floor(y0 - pad));
  const double right = std::min<double>(img.width, std::ceil(x1 + pad));
  const double lower = std::min<double>(img.height, std::ceil(y1 + pad));
  if (!(right > left && lower > upper)) return -1;
  const int x = static_cast<int>(left);
  const int y = static_cast<int>(upper);
  const int w = static_cast<int>(right) - x;
  const int h = static_cast<int>(lower) - y;
  constexpr int kGrid = 16;
  constexpr int kBrighter = 51;
  int lumas[256] = {};
  for (int j = 0; j < kGrid; j++) {
    const uint8_t *row = img.data + static_cast<ptrdiff_t>(y + (2 * j + 1) * h / (2 * kGrid)) * img.row_stride;
    for (int i = 0; i < kGrid; i++) {
      const uint8_t *p = row + static_cast<ptrdiff_t>(x + (2 * i + 1) * w / (2 * kGrid)) * img.pixel_stride;
      lumas[(54 * p[img.red] + 183 * p[img.green] + 19 * p[img.blue]) >> 8]++;
    }
  }
  int v = 255;
  for (int brighter = lumas[v]; brighter <= kBrighter && v > 0; brighter += lumas[v]) v--;
  return static_cast<float>(v / 255.0);
}
