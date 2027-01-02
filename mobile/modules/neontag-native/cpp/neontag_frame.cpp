// Port of the per-pose part of client/src/ar/descriptor.ts. Players compare each other's descriptors, so the numbers must
// not differ: change both files together. mobile/__tests__/nativeFrame.test.ts runs both on the same pictures.
// Build with -ffp-contract=off: a fused multiply-add rounds differently from JavaScript.

#include "neontag_frame.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace {

constexpr int kHueBins = 12;
constexpr int kSatLevels = 2;
constexpr int kAchromaticOffset = kHueBins * kSatLevels;
constexpr int kRegionBins = 28;
constexpr int kShirt = 0;
constexpr int kTrousers = kRegionBins;
static_assert(kRegionBins * 2 == NT_DESCRIPTOR_LENGTH, "descriptor length");

constexpr int kGrid = 9;
constexpr int kMinRegionSamples = 12;
constexpr double kShoulderMinV = 0.5;
constexpr double kJointMinV = 0.3;
constexpr double kShirtT0 = 0.12;
constexpr double kShirtT1 = 0.6;
constexpr double kShirtFullDepth = 0.5;
constexpr double kPartialT0 = 0.04;
constexpr double kPartialMinDepth = 0.05;
constexpr double kPartialS0 = 0.06;
constexpr double kFaceMinV = 0.5;
constexpr double kMinNoseHeight = 0.4;
constexpr double kHipEstimateFactor = 1.3;
constexpr double kHueStep = 360.0 / kHueBins;

enum Landmark { kNose = 0, kLeftEar = 7, kRightEar = 8, kLeftShoulder = 11, kRightShoulder = 12, kLeftHip = 23, kRightHip = 24, kLeftKnee = 25, kRightKnee = 26 };

struct P2 {
  double x;
  double y;
};

struct Point {
  double x;
  double y;
  double v;
  bool finite() const { return std::isfinite(x) && std::isfinite(y); }
};

Point at(const float *lms, int i) {
  const float *p = lms + i * 4;
  return {p[0], p[1], std::isfinite(p[3]) ? static_cast<double>(p[3]) : 0.0};
}

void binColor(double r, double g, double b, double *region) {
  const double max = std::max({r, g, b});
  const double min = std::min({r, g, b});
  const double d = max - min;
  const double v = max / 255;
  const double s = max <= 0 ? 0 : d / max;
  double h = 0;
  if (d > 0) {
    if (max == r) h = 60 * std::fmod((g - b) / d, 6.0);
    else if (max == g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
    if (h >= 360) h -= 360;
  }
  if (v < 0.2) {
    region[kAchromaticOffset] += 1;
    return;
  }
  if (s < 0.22) {
    region[kAchromaticOffset + (v < 0.45 ? 1 : v < 0.75 ? 2 : 3)] += 1;
    return;
  }
  const double p = (h - kHueStep / 2) / kHueStep;
  const double k0 = std::floor(p);
  const double f = p - k0;
  const int b0 = ((static_cast<int>(k0) % kHueBins) + kHueBins) % kHueBins;
  const int b1 = (b0 + 1) % kHueBins;
  const int base = s < 0.5 ? 0 : kHueBins;
  region[base + b0] += 1 - f;
  region[base + b1] += f;
}

int sampleRegion(const nt_image &img, P2 a0, P2 a1, P2 b0, P2 b1, double s0, double s1, double t0, double t1, int step,
                 double *region) {
  const double W = img.width;
  const double H = img.height;
  int count = 0;
  for (int j = 0; j < kGrid; j++) {
    const double t = t0 + ((t1 - t0) * j) / (kGrid - 1);
    for (int i = 0; i < kGrid; i++) {
      const double s = s0 + ((s1 - s0) * i) / (kGrid - 1);
      const double topX = a0.x + (a1.x - a0.x) * s;
      const double topY = a0.y + (a1.y - a0.y) * s;
      const double botX = b0.x + (b1.x - b0.x) * s;
      const double botY = b0.y + (b1.y - b0.y) * s;
      const double px = topX + (botX - topX) * t;
      const double py = topY + (botY - topY) * t;
      if (!(px >= 0 && px < W && py >= 0 && py < H)) continue;
      const int cx = static_cast<int>(px);
      const int cy = static_cast<int>(py);
      double r = 0;
      double g = 0;
      double b = 0;
      int n = 0;
      const int inc = step ? step : 1;
      for (int y = cy - step; y <= cy + step; y += inc) {
        if (y < 0 || y >= img.height) continue;
        const uint8_t *row = img.data + static_cast<ptrdiff_t>(y) * img.row_stride;
        for (int x = cx - step; x <= cx + step; x += inc) {
          if (x < 0 || x >= img.width) continue;
          const uint8_t *q = row + static_cast<ptrdiff_t>(x) * img.pixel_stride;
          r += q[img.red];
          g += q[img.green];
          b += q[img.blue];
          n++;
        }
      }
      if (n == 0) continue;
      binColor(r / n, g / n, b / n, region);
      count++;
    }
  }
  return count;
}

int neighbourhoodStep(double patchW, double patchH) {
  const double cell = std::min(patchW, patchH) / (kGrid - 1);
  return cell >= 6 ? 2 : cell >= 3 ? 1 : 0;
}

void normalizeRegion(double *region) {
  double sum = 0;
  for (int i = 0; i < kRegionBins; i++) sum += region[i];
  for (int i = 0; i < kRegionBins; i++) region[i] = sum > 0 ? region[i] / sum : 0;
}

struct Quads {
  P2 LS, RS, LH, RH, LK, RK;
  double sw;
  bool knees;
};

P2 px(const Point &p, double W, double H) { return {p.x * W, p.y * H}; }

bool bodyInsideFace(const float *lms, P2 LS, P2 RS, double sw, double W, double H) {
  const Point nose = at(lms, kNose);
  if (nose.v < kFaceMinV || at(lms, kLeftEar).v < kFaceMinV || at(lms, kRightEar).v < kFaceMinV) return false;
  return std::hypot((LS.x + RS.x) / 2 - nose.x * W, (LS.y + RS.y) / 2 - nose.y * H) < kMinNoseHeight * sw;
}

bool descriptorQuads(const float *lms, double W, double H, Quads &q) {
  const Point ls = at(lms, kLeftShoulder);
  const Point rs = at(lms, kRightShoulder);
  if (!ls.finite() || !rs.finite() || ls.v < kShoulderMinV || rs.v < kShoulderMinV) return false;
  q.LS = px(ls, W, H);
  q.RS = px(rs, W, H);
  q.sw = std::hypot(q.RS.x - q.LS.x, q.RS.y - q.LS.y);
  if (!(q.sw >= 1) || bodyInsideFace(lms, q.LS, q.RS, q.sw, W, H)) return false;

  const Point lh = at(lms, kLeftHip);
  const Point rh = at(lms, kRightHip);
  if (lh.finite() && rh.finite() && lh.v >= kJointMinV && rh.v >= kJointMinV) {
    q.LH = px(lh, W, H);
    q.RH = px(rh, W, H);
  } else {
    const double ux = (q.RS.x - q.LS.x) / q.sw;
    const double uy = (q.RS.y - q.LS.y) / q.sw;
    double dx = -uy;
    double dy = ux;
    const Point nose = at(lms, kNose);
    const double mx = (q.LS.x + q.RS.x) / 2;
    const double my = (q.LS.y + q.RS.y) / 2;
    double dot = 0;
    if (nose.finite() && nose.v >= kJointMinV) dot = (mx - nose.x * W) * dx + (my - nose.y * H) * dy;
    if (std::fabs(dot) < 1e-6) dot = dy;
    if (dot < 0) {
      dx = -dx;
      dy = -dy;
    }
    const double off = kHipEstimateFactor * q.sw;
    q.LH = {q.LS.x + dx * off, q.LS.y + dy * off};
    q.RH = {q.RS.x + dx * off, q.RS.y + dy * off};
  }
  const Point lk = at(lms, kLeftKnee);
  const Point rk = at(lms, kRightKnee);
  q.knees = lk.finite() && rk.finite() && lk.v >= kJointMinV && rk.v >= kJointMinV;
  if (q.knees) {
    q.LK = px(lk, W, H);
    q.RK = px(rk, W, H);
  }
  return true;
}

double visibleTorsoDepth(const Quads &q, double W, double H) {
  const double x0 = (q.LS.x + q.RS.x) / 2;
  const double y0 = (q.LS.y + q.RS.y) / 2;
  const double dx = (q.LH.x + q.RH.x) / 2 - x0;
  const double dy = (q.LH.y + q.RH.y) / 2 - y0;
  if (!(x0 >= 0 && x0 < W && y0 >= 0 && y0 < H)) return 0;
  double t = kShirtT1;
  if (dx > 0) t = std::min(t, (W - 1 - x0) / dx);
  else if (dx < 0) t = std::min(t, -x0 / dx);
  if (dy > 0) t = std::min(t, (H - 1 - y0) / dy);
  else if (dy < 0) t = std::min(t, -y0 / dy);
  return std::max(0.0, t);
}

int compute(const nt_image &img, const float *lms, double *out) {
  const double W = img.width;
  const double H = img.height;
  Quads q;
  if (!descriptorQuads(lms, W, H, q)) return NT_DESCRIPTOR_NONE;
  const double torsoLen = std::hypot((q.LH.x + q.RH.x) / 2 - (q.LS.x + q.RS.x) / 2, (q.LH.y + q.RH.y) / 2 - (q.LS.y + q.RS.y) / 2);
  const double depth = visibleTorsoDepth(q, W, H);
  int n;
  if (depth >= kShirtFullDepth) {
    const int step = neighbourhoodStep(q.sw * 0.6, torsoLen * 0.48);
    n = sampleRegion(img, q.LS, q.RS, q.LH, q.RH, 0.2, 0.8, kShirtT0, kShirtT1, step, out + kShirt);
  } else if (depth >= kPartialMinDepth) {
    const int step = neighbourhoodStep(q.sw * (1 - 2 * kPartialS0), torsoLen * (depth - kPartialT0));
    n = sampleRegion(img, q.LS, q.RS, q.LH, q.RH, kPartialS0, 1 - kPartialS0, kPartialT0, depth, step, out + kShirt);
  } else {
    return NT_DESCRIPTOR_NONE;
  }
  if (n < kMinRegionSamples) return NT_DESCRIPTOR_NONE;
  normalizeRegion(out + kShirt);

  if (q.knees) {
    const double hipW = std::hypot(q.RH.x - q.LH.x, q.RH.y - q.LH.y);
    const double thighLen = std::hypot((q.LK.x + q.RK.x) / 2 - (q.LH.x + q.RH.x) / 2, (q.LK.y + q.RK.y) / 2 - (q.LH.y + q.RH.y) / 2);
    const int step = neighbourhoodStep(hipW * 0.7, thighLen * 0.45);
    const int legs = sampleRegion(img, q.LH, q.RH, q.LK, q.RK, 0.15, 0.85, 0.15, 0.6, step, out + kTrousers);
    if (legs < kMinRegionSamples) std::fill(out + kTrousers, out + kTrousers + kRegionBins, 0.0);
    else normalizeRegion(out + kTrousers);
  }
  return depth < kShirtFullDepth ? NT_DESCRIPTOR_PARTIAL : NT_DESCRIPTOR_FULL;
}

}  // namespace

int nt_valid_image(const nt_image *img) {
  return img && img->data && img->width > 0 && img->height > 0 && img->pixel_stride > 0 &&
         img->row_stride >= img->width * img->pixel_stride && std::min({img->red, img->green, img->blue}) >= 0 &&
         std::max({img->red, img->green, img->blue}) < img->pixel_stride;
}

int nt_descriptor(const nt_image *image, const float *landmarks, float *out) {
  if (!out) return NT_DESCRIPTOR_NONE;
  std::fill(out, out + NT_DESCRIPTOR_LENGTH, 0.0f);
  if (!landmarks || !nt_valid_image(image)) return NT_DESCRIPTOR_NONE;
  double bins[NT_DESCRIPTOR_LENGTH] = {};
  const int kind = compute(*image, landmarks, bins);
  if (kind != NT_DESCRIPTOR_NONE) {
    for (int i = 0; i < NT_DESCRIPTOR_LENGTH; i++) out[i] = static_cast<float>(bins[i]);
  }
  return kind;
}

size_t nt_write_frame(uint8_t *target, size_t capacity, const nt_frame_header *header, const float *landmarks,
                      int32_t pose_count, const nt_person *people, const nt_image *image) {
  if (!target || !header || pose_count < 0 || (pose_count > 0 && !landmarks)) return 0;
  const int count = std::min<int32_t>(pose_count, NT_MAX_POSES);
  const size_t size = NT_HEADER_VALUES * sizeof(double) + static_cast<size_t>(count) * NT_POSE_FLOATS * sizeof(float);
  if (capacity < size) return 0;
  const double values[NT_HEADER_VALUES] = {NT_LAYOUT_VERSION, header->generation, header->capture_ms, header->width,
                                           header->height, header->crop_x, header->crop_y, header->crop_w, header->crop_h,
                                           header->inference_ms, header->delegate, header->finder_every, header->finder_pose_ms,
                                           header->finder_detector_ms, header->finder_crop_ms, static_cast<double>(count)};
  // memcpy: the target need not be aligned.
  std::memcpy(target, values, sizeof(values));
  uint8_t *p = target + sizeof(values);
  for (int i = 0; i < count; i++) {
    float pose[NT_POSE_FLOATS];
    const float *lms = landmarks + i * NT_LANDMARK_FLOATS;
    std::memcpy(pose, lms, NT_LANDMARK_FLOATS * sizeof(float));
    float *rest = pose + NT_LANDMARK_FLOATS;
    // A guessed body whose clothes cannot be read counts like a picture without pixels.
    const nt_image *pixels = !people || people[i].readable > 0 ? image : nullptr;
    const int kind = nt_descriptor(pixels, lms, rest + 1);
    rest[0] = static_cast<float>(kind);
    rest += 1 + NT_DESCRIPTOR_LENGTH;
    rest[0] = nt_light(pixels, lms);
    rest += 1;
    std::fill(rest, rest + 5, 0.0f);
    if (people) {
      const nt_person &p = people[i];
      rest[0] = p.found_by;
      rest[1] = static_cast<float>(header->crop_x + p.x * header->crop_w);
      rest[2] = static_cast<float>(header->crop_y + p.y * header->crop_h);
      rest[3] = static_cast<float>(p.w * header->crop_w);
      rest[4] = static_cast<float>(p.h * header->crop_h);
    }
    // Both descriptions or only the old one: the kind (whole or partial view) holds for both.
    uint8_t outfit[NT_OUTFIT_BYTES] = {};
    if (kind != NT_DESCRIPTOR_NONE) nt_outfit(pixels, lms, outfit);
    std::memcpy(rest + 5, outfit, sizeof(outfit));
    std::memcpy(p, pose, sizeof(pose));
    p += sizeof(pose);
  }
  return size;
}
