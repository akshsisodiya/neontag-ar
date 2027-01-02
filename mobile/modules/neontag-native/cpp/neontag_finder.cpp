#include "neontag_finder.h"

#include <algorithm>
#include <cmath>
#include <limits>

#include "neontag_finder_rules.h"

namespace neontag {

namespace {

// The same names and values as in personFinder.ts, where they are explained.
constexpr double kMinScore = 0.3;
constexpr double kCutScore = 0.8;
constexpr double kCutMargin = 0.035;
constexpr double kSameBox = 0.5;
constexpr double kCutInside = 0.7;
constexpr double kSamePerson = 0.3;
constexpr double kNear = 0.8;
constexpr double kNearRatio = 1.6;
constexpr double kDouble = 0.6;
constexpr int kKeepPictures = 3;
constexpr int kKeepLong = 6;
constexpr int kBodyPictures = 5;
constexpr int kBoxesNeeded = 2;
constexpr double kCropGrow = 1.3;
constexpr double kCropMin = 24;
constexpr int kFails = 2;
constexpr int kFailWait = 3;
constexpr int kMaxWait = 8;
constexpr double kAimBonus = 4;
constexpr double kSameSkeleton = 0.35;

constexpr double kShoulderY = 0.2;
constexpr double kHipY = 0.48;
constexpr double kShoulderX = 0.21;
constexpr double kHipX = 0.13;
constexpr double kGuessedV = 0.6;
constexpr double kHeightPerWidth = 2.4;
constexpr double kWidthPerHeight = 0.45;

constexpr int kJoints = NT_NUM_LANDMARKS;
constexpr int kLS = 11;
constexpr int kRS = 12;
constexpr int kLH = 23;
constexpr int kRH = 24;
constexpr int kTorso[] = {kLS, kRS, kLH, kRH};

constexpr double kFigure[kJoints][2] = {
    {0, 0.09}, {0.02, 0.075}, {0.03, 0.075}, {0.04, 0.075}, {-0.02, 0.075}, {-0.03, 0.075}, {-0.04, 0.075}, {0.07, 0.085}, {-0.07, 0.085},
    {0.02, 0.11}, {-0.02, 0.11},
    {kShoulderX, kShoulderY}, {-kShoulderX, kShoulderY}, {0.25, 0.34}, {-0.25, 0.34}, {0.26, 0.47}, {-0.26, 0.47},
    {0.26, 0.5}, {-0.26, 0.5}, {0.26, 0.5}, {-0.26, 0.5}, {0.26, 0.49}, {-0.26, 0.49},
    {kHipX, kHipY}, {-kHipX, kHipY}, {0.13, 0.72}, {-0.13, 0.72}, {0.12, 0.94}, {-0.12, 0.94}, {0.12, 0.96}, {-0.12, 0.96}, {0.12, 0.98},
    {-0.12, 0.98},
};

constexpr double kStrongMs = 50;
constexpr double kGoodMs = 125;
constexpr double kSlowestMs = 167;
constexpr double kRoom = 0.85;
constexpr int kRuns = 3;
constexpr double kUpAfterMs = 3000;
constexpr double kOffMs = 20000;
constexpr double kOffMaxMs = 160000;
constexpr double kCoolMs = 60000;

constexpr double kInfinity = std::numeric_limits<double>::infinity();

/** Math.round() of JavaScript. */
double roundLikeJs(double v) { return std::floor(v + 0.5); }

double common(const Box &a, const Box &b) {
  const double w = std::min(a.x1, b.x1) - std::max(a.x0, b.x0);
  const double h = std::min(a.y1, b.y1) - std::max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

double area(const Box &b) { return b.width() * b.height(); }

double overlap(const Box &a, const Box &b) {
  const double i = common(a, b);
  return i > 0 ? i / (area(a) + area(b) - i) : 0;
}

/** The part of a box that lies in a tile. */
Box within(const Box &b, const Box &tile) {
  return {std::max(b.x0, tile.x0), std::max(b.y0, tile.y0), std::min(b.x1, tile.x1), std::min(b.y1, tile.y1)};
}

void setBox(Box &to, const Box &from) { to = from; }

}  // namespace

// ---- How people are found ---------------------------------------------------------------------------------------

PersonFinder::PersonFinder() : keep_(kKeepPictures) {
  people_.reserve(32);
  kept_.reserve(32);
  list_.reserve(2 * NT_FINDER_MAX_BOXES);
  chosen_.reserve(2 * NT_FINDER_MAX_BOXES);
  out_.reserve(NT_MAX_POSES);
}

void PersonFinder::reset() {
  people_.clear();
  lastTile_ = -1;
  repeated_ = false;
  cropOf_ = -1;
}

void PersonFinder::move(double ax, double bx, double ay, double by) {
  for (Person &p : people_) {
    p.x0 = ax * p.x0 + bx;
    p.x1 = ax * p.x1 + bx;
    p.y0 = ay * p.y0 + by;
    p.y1 = ay * p.y1 + by;
  }
}

void PersonFinder::begin(double W, double H) {
  k_++;
  W_ = W;
  H_ = H;
  tiles_ = std::max(W, H) < 1.2 * std::min(W, H) ? 1 : 2;
  cropOf_ = -1;
  for (Person &p : people_) p.fresh = nullptr;
}

int PersonFinder::nextTiles() {
  keep_ = k_ - searched_ > 2 ? kKeepLong : kKeepPictures;
  searched_ = k_;
  if (tiles_ == 1) {
    lastTile_ = 0;
    return 1;
  }
  if (lastTile_ < 0) {
    lastTile_ = 1;
    return 3;
  }
  const bool again = !repeated_ && std::any_of(people_.begin(), people_.end(), [this](const Person &p) {
    return p.posed == 0 && p.boxes < kBoxesNeeded && inTile(p, lastTile_);
  });
  repeated_ = again;
  if (!again) lastTile_ = 1 - lastTile_;
  return 1 << lastTile_;
}

bool PersonFinder::inTile(const Box &b, int i) const {
  const Box t = tile(i);
  const double x = (b.x0 + b.x1) / 2;
  const double y = (b.y0 + b.y1) / 2;
  return x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1;
}

Box PersonFinder::tile(int i) const {
  if (tiles_ == 1) return {0, 0, W_, H_};
  if (W_ >= H_) {
    const double s = roundLikeJs(std::max(H_, 0.5625 * W_));
    return i == 0 ? Box{0, 0, s, H_} : Box{W_ - s, 0, W_, H_};
  }
  const double s = roundLikeJs(std::max(W_, 0.5625 * H_));
  return i == 0 ? Box{0, 0, W_, s} : Box{0, H_ - s, W_, H_};
}

void PersonFinder::look(const std::vector<ScoredBox> &found, const Skeleton *skeletons, int count) {
  if (!found.empty()) takeBoxes(found);
  count = std::min(count, NT_MAX_POSES);
  std::copy(skeletons, skeletons + count, fresh_.begin());
  std::array<bool, NT_MAX_POSES> taken{};
  // The sure pairs of everybody first, then the less sure ones.
  for (int round = 0; round < 3; round++) {
    for (int i = 0; i < count; i++) {
      if (taken[i]) continue;
      Person *p = ownerOf(fresh_[i], round);
      if (!p) continue;
      takeSkeleton(*p, &fresh_[i], FoundBy::kSkeleton);
      taken[i] = true;
    }
  }
  for (int i = 0; i < count; i++) {
    if (!taken[i]) takeSkeleton(add(boxOf(fresh_[i])), &fresh_[i], FoundBy::kSkeleton);
  }
}

void PersonFinder::takeBoxes(const std::vector<ScoredBox> &found) {
  list_.clear();
  for (const ScoredBox &b : found) {
    if (!(b.score >= kMinScore) || !(b.width() > 2) || !(b.height() > 4)) continue;
    const Box t = tile(b.tile);
    const double near = kCutMargin * std::max(t.width(), t.height());
    const bool cut = (b.x0 < t.x0 + near && t.x0 > 0) || (b.x1 > t.x1 - near && t.x1 < W_) || (b.y0 < t.y0 + near && t.y0 > 0) ||
                     (b.y1 > t.y1 - near && t.y1 < H_);
    Candidate c;
    setBox(c, b);
    c.score = cut ? b.score * kCutScore : b.score;
    c.tile = b.tile;
    c.cut = cut;
    c.used = false;
    list_.push_back(c);
  }
  // Best first; equal ones stay in order.
  std::stable_sort(list_.begin(), list_.end(), [](const Candidate &a, const Candidate &b) { return a.score > b.score; });
  chosen_.clear();
  for (const Candidate &b : list_) {
    const auto rest = std::find_if(chosen_.begin(), chosen_.end(), [&](const Candidate &c) { return isRest(b, c); });
    if (rest != chosen_.end()) {
      join(*rest, b);
      continue;
    }
    const bool known = std::any_of(chosen_.begin(), chosen_.end(), [&b](const Candidate &c) {
      return overlap(b, c) >= kSameBox || ((b.cut || c.cut) && common(b, c) >= kCutInside * (b.cut ? area(b) : area(c)));
    });
    if (!known) chosen_.push_back(b);
  }
  for (Candidate &b : chosen_) {
    Person *best = nullptr;
    double most = 0;
    for (Person &p : people_) {
      if (p.boxed == k_) continue;
      // A part of somebody whom the other tile showed whole.
      const double same = b.cut ? std::max({overlap(p, b), common(p, b) / area(b) - 0.3, overlap(within(p, tile(b.tile)), b)}) : overlap(p, b);
      if ((same >= kSamePerson || isRest(p, b)) && same > most) {
        best = &p;
        most = same;
      }
    }
    if (!best) continue;
    takeBox(*best, b);
    b.used = true;
  }
  for (const Candidate &b : chosen_) {
    if (b.used) continue;
    Person *p = nearest(b, [this](const Person &q) { return q.boxed != k_; });
    takeBox(p ? *p : add(b), b);
  }
}

/** a becomes the whole of two parts. */
void PersonFinder::join(TileBox &a, const Box &b) {
  setBox(a, {std::min(a.x0, b.x0), std::min(a.y0, b.y0), std::max(a.x1, b.x1), std::max(a.y1, b.y1)});
  a.cut = false;
}

/** Two boxes cut off by the edges of their tiles are one person when they agree in the strip that both tiles show. */
bool PersonFinder::isRest(const TileBox &a, const TileBox &b) const {
  return a.cut && b.cut && a.tile != b.tile && overlap(within(a, tile(b.tile)), within(b, tile(a.tile))) >= kSameBox;
}

void PersonFinder::takeBox(Person &p, const Candidate &b) {
  // The whole box of before is better than a part.
  p.old = false;
  if (p.seen > 0 && isRest(p, b)) {
    join(p, b);
  } else if (!b.cut || p.cut || p.seen == 0) {
    setBox(p, b);
    p.cut = b.cut;
  } else if (overlap(within(p, tile(b.tile)), b) >= kSameBox) {
    follow(p, b);
  } else {
    p.old = true;
  }
  p.tile = b.tile;
  p.boxed = k_;
  p.seen = k_;
  p.boxes++;
}

/** Moves the whole box of before along with the part that one tile shows: by the side that is not cut off, and by the middle across. */
void PersonFinder::follow(Person &p, const TileBox &b) const {
  const bool wide = W_ >= H_;
  const bool first = b.tile == 0;
  const double dx = wide ? (first ? b.x0 - p.x0 : b.x1 - p.x1) : (b.x0 + b.x1 - p.x0 - p.x1) / 2;
  const double dy = wide ? (b.y0 + b.y1 - p.y0 - p.y1) / 2 : first ? b.y0 - p.y0 : b.y1 - p.y1;
  p.x0 += dx;
  p.x1 += dx;
  p.y0 += dy;
  p.y1 += dy;
}

PersonFinder::Person *PersonFinder::ownerOf(const Skeleton &s, int round) {
  Person *best = nullptr;
  if (round == 0) {
    double bestD = kInfinity;
    for (Person &p : people_) {
      if (p.fresh || !covers(s, p)) continue;
      const double d = std::abs(middle(s).x - (p.x0 + p.x1) / 2);
      if (d >= bestD) continue;
      best = &p;
      bestD = d;
    }
    return best;
  }
  const Box b = boxOf(s);
  if (round == 2) return nearest(b, [this](const Person &p) { return !p.fresh && p.boxed != k_; });
  double most = 0;
  for (Person &p : people_) {
    if (p.fresh) continue;
    const double same = overlap(p, b);
    if (same < kSamePerson || same <= most) continue;
    best = &p;
    most = same;
  }
  return best;
}

template <typename Free>
PersonFinder::Person *PersonFinder::nearest(const Box &b, Free free) {
  Person *best = nullptr;
  double bestD = kInfinity;
  for (Person &p : people_) {
    if (!free(p)) continue;
    const double big = std::max(p.height(), b.height());
    const double d = std::hypot(p.x0 + p.x1 - b.x0 - b.x1, p.y0 + p.y1 - b.y0 - b.y1) / 2;
    if (d > kNear * big || big > kNearRatio * std::min(p.height(), b.height()) || d >= bestD) continue;
    best = &p;
    bestD = d;
  }
  return best;
}

PersonFinder::Person &PersonFinder::add(const Box &b) {
  people_.emplace_back();
  setBox(people_.back(), b);
  return people_.back();
}

void PersonFinder::takeSkeleton(Person &p, const Skeleton *skeleton, FoundBy by) {
  const Skeleton &s = *skeleton;
  // A whole skeleton knows more than a part of the box.
  if (p.boxed != k_ || p.cut || p.old) {
    const Box b = boxOf(s);
    if (by == FoundBy::kSkeleton || overlap(b, p) > kSamePerson) {
      setBox(p, b);
      p.cut = false;
    }
  }
  p.fresh = skeleton;
  p.by = by;
  p.seen = k_;
  p.posed = k_;
  p.fails = 0;
  p.side = s[kLS].x >= s[kRS].x ? 1 : -1;
  const double w = std::max(1.0, p.width());
  const double h = std::max(1.0, p.height());
  for (int i = 0; i < kJoints; i++) {
    p.body[2 * i] = (s[i].x * W_ - p.x0) / w;
    p.body[2 * i + 1] = (s[i].y * H_ - p.y0) / h;
  }
}

bool PersonFinder::nextCrop(Square &at) {
  cropOf_ = -1;
  double most = -1;
  for (size_t i = 0; i < people_.size(); i++) {
    const Person &p = people_[i];
    if (p.fresh || (p.fails >= kFails && k_ - p.tried < kFailWait)) continue;
    const int last = std::max(p.tried, p.posed);
    const int waited = last == 0 ? kMaxWait : std::min(kMaxWait, k_ - last);
    const double side = std::min(1.0, std::abs(p.x0 + p.x1 - W_) / W_);
    const double rank = waited + kAimBonus * (1 - side);
    if (rank <= most) continue;
    cropOf_ = static_cast<int>(i);
    most = rank;
  }
  if (cropOf_ < 0) return false;
  Person &best = people_[cropOf_];
  const double size = roundLikeJs(std::max(kCropMin, kCropGrow * std::max(best.width(), best.height())));
  crop_ = {roundLikeJs((best.x0 + best.x1 - size) / 2), roundLikeJs((best.y0 + best.y1 - size) / 2), size};
  best.tried = k_;
  at = crop_;
  return true;
}

bool PersonFinder::takeCrop(Skeleton *skeletons, int count) {
  if (cropOf_ < 0) return false;
  Person &p = people_[cropOf_];
  cropOf_ = -1;
  const Square at = crop_;
  const double w = p.width();
  const double h = p.height();
  const Skeleton *best = nullptr;
  double most = -1;
  for (int i = 0; i < count; i++) {
    Skeleton &s = skeletons[i];
    for (Joint &l : s) {
      l.x = (l.x * at.size + at.x) / W_;
      l.y = (l.y * at.size + at.y) / H_;
      l.z = (l.z * at.size) / W_;
    }
    const Joint m = middle(s);
    if (m.x < p.x0 - 0.05 * w || m.x > p.x1 + 0.05 * w || m.y < p.y0 - 0.05 * h || m.y > p.y1 + 0.05 * h) continue;
    // Somebody in front of them who was found already.
    if (std::any_of(people_.begin(), people_.end(), [&](const Person &q) { return q.fresh && isSame(*q.fresh, s); })) continue;
    const double fit = overlap(extent(s, 0.5, 5), p);
    if (fit <= most) continue;
    best = &s;
    most = fit;
  }
  if (!best) {
    p.fails++;
    return false;
  }
  fresh_.back() = *best;
  takeSkeleton(p, &fresh_.back(), FoundBy::kCrop);
  return true;
}

const std::vector<FoundPerson> &PersonFinder::finish() {
  people_.erase(std::remove_if(people_.begin(), people_.end(), [this](const Person &p) { return k_ - p.seen > keep_; }), people_.end());
  std::stable_sort(people_.begin(), people_.end(), [](const Person &a, const Person &b) {
    if (a.posed != b.posed) return a.posed > b.posed;
    if (byPose(a) != byPose(b)) return byPose(a);
    if (a.seen != b.seen) return a.seen > b.seen;
    return a.height() > b.height();
  });
  kept_.clear();
  for (const Person &p : people_) {
    const bool twice = !p.fresh && std::any_of(kept_.begin(), kept_.end(), [&](const Person &q) {
      return overlap(p, q) > kDouble || (p.seen < k_ && q.fresh && covers(*q.fresh, p));
    });
    const bool part = !byPose(p) && std::any_of(kept_.begin(), kept_.end(), [&](const Person &q) { return isPart(p, q); });
    if (!twice && !part) kept_.push_back(p);
  }
  people_.swap(kept_);
  out_.clear();
  for (const Person &p : people_) {
    if (out_.size() >= NT_MAX_POSES) break;
    if (!p.fresh && (p.seen < k_ || (p.posed == 0 && p.boxes < kBoxesNeeded))) continue;
    out_.emplace_back();
    FoundPerson &f = out_.back();
    f.box = p;
    if (p.fresh) {
      f.landmarks = *p.fresh;
      f.by = p.by;
      f.readable = true;
    } else {
      guess(p, f.landmarks);
      f.by = FoundBy::kBox;
      f.readable = !p.cut && !p.old && !isHidden(p);
    }
  }
  return out_;
}

/** p is what one tile showed of q. */
bool PersonFinder::isPart(const Person &p, const Person &q) const { return p.cut && overlap(within(q, tile(p.tile)), p) >= kSameBox; }

void PersonFinder::guess(const Person &p, Skeleton &out) const {
  const double w = p.width();
  const double h = p.height();
  const bool moved = p.posed > 0 && k_ - p.posed <= kBodyPictures;
  const double tall = p.y1 > H_ - 4 ? std::max(h, kHeightPerWidth * w) : h;
  const double wide = std::min(w, kWidthPerHeight * tall) * p.side;
  for (int i = 0; i < kJoints; i++) {
    const double x = moved ? p.x0 + p.body[2 * i] * w : (p.x0 + p.x1) / 2 + kFigure[i][0] * wide;
    const double y = p.y0 + (moved ? p.body[2 * i + 1] * h : kFigure[i][1] * tall);
    const bool torso = i == kLS || i == kRS || i == kLH || i == kRH;
    out[i] = {x / W_, y / H_, 0, torso ? kGuessedV : 0};
  }
}

bool PersonFinder::isHidden(const Person &p) const {
  const double w = p.width();
  const double h = p.height();
  const Box shirt{p.x0 + 0.25 * w, p.y0 + kShoulderY * h, p.x1 - 0.25 * w, p.y0 + kHipY * h};
  return std::any_of(people_.begin(), people_.end(),
                     [&](const Person &q) { return &q != &p && q.y1 > p.y1 + 0.02 * h && common(shirt, q) > 0.3 * area(shirt); });
}

Joint PersonFinder::middle(const Skeleton &s) const {
  return {((s[kLS].x + s[kRS].x + s[kLH].x + s[kRH].x) / 4) * W_, ((s[kLS].y + s[kRS].y + s[kLH].y + s[kRH].y) / 4) * H_, 0, 0};
}

double PersonFinder::torso(const Skeleton &s) const {
  const double length = std::hypot(((s[kLS].x + s[kRS].x - s[kLH].x - s[kRH].x) / 2) * W_, ((s[kLS].y + s[kRS].y - s[kLH].y - s[kRH].y) / 2) * H_);
  return std::max({1.0, length, 1.3 * std::hypot((s[kLS].x - s[kRS].x) * W_, (s[kLS].y - s[kRS].y) * H_)});
}

bool PersonFinder::isSame(const Skeleton &a, const Skeleton &b) const {
  double sum = 0;
  for (const int i : kTorso) sum += std::hypot((a[i].x - b[i].x) * W_, (a[i].y - b[i].y) * H_);
  return sum / 4 < kSameSkeleton * std::max(torso(a), torso(b));
}

bool PersonFinder::covers(const Skeleton &s, const Box &b) const {
  const Joint m = middle(s);
  const double part = torso(s) / b.height();
  return m.x >= b.x0 && m.x <= b.x1 && m.y >= b.y0 && m.y <= b.y1 && std::abs(m.x - (b.x0 + b.x1) / 2) < 0.3 * b.width() + 2 && part > 0.12 &&
         part < 0.8;
}

Box PersonFinder::extent(const Skeleton &s, double minV, int few) const {
  const auto seen = std::count_if(s.begin(), s.end(), [minV](const Joint &l) { return l.v > minV; });
  Box b{kInfinity, kInfinity, -kInfinity, -kInfinity};
  for (const Joint &l : s) {
    if (seen > few && !(l.v > minV)) continue;
    b.x0 = std::min(b.x0, l.x * W_);
    b.x1 = std::max(b.x1, l.x * W_);
    b.y0 = std::min(b.y0, l.y * H_);
    b.y1 = std::max(b.y1, l.y * H_);
  }
  return b;
}

Box PersonFinder::boxOf(const Skeleton &s) const {
  const Box b = extent(s, 0.3, 6);
  const double h = b.height();
  return {b.x0 - 0.05 * h, b.y0 - 0.1 * h, b.x1 + 0.05 * h, b.y1 + 0.05 * h};
}

// ---- How often --------------------------------------------------------------------------------------------------

namespace {

/** a runs less often than b. */
bool slower(int a, int b) { return (a == 0 ? 4 : a) > (b == 0 ? 4 : b); }

}  // namespace

FinderPace::FinderPace() : offMs_(kOffMs) {}

bool FinderPace::next(double now) {
  if (!started_) since_ = now;
  started_ = true;
  if (rate_ == 0) {
    // A new try, when the pose model alone leaves room for it.
    if (now - since_ < offMs_ || base_ > kRoom * kSlowestMs) return false;
    offMs_ = std::min(kOffMaxMs, 2 * offMs_);
    detector_ = 0;
    crop_ = 0;
    change(3, now);
  }
  return count_++ % rate_ == 0;
}

void FinderPace::add(double now, double baseMs, double detectorMs, int tiles, double cropMs) {
  base_ = base_ > 0 ? base_ + 0.2 * (baseMs - base_) : baseMs;
  if (rate_ == 0) return;
  crop_ += 0.2 * (cropMs - crop_);
  if (tiles > 0) {
    const double ms = detectorMs / tiles;
    detector_ = detector_ > 0 ? detector_ + 0.4 * (ms - detector_) : ms;
    runs_++;
  }
  if (runs_ < kRuns && cost(3) <= 2 * kSlowestMs) return;
  if (now - since_ >= kCoolMs) offMs_ = kOffMs;
  const int fits = best(1);
  if (slower(fits, rate_)) {
    change(fits, now);
  } else if (now - since_ >= kUpAfterMs && slower(rate_, best(kRoom))) {
    change(rate_ - 1, now);
  }
}

int FinderPace::best(double room) const {
  if (cost(1) <= room * kStrongMs) return 1;
  if (cost(2) <= room * kGoodMs) return 2;
  return cost(3) <= room * kSlowestMs ? 3 : 0;
}

void FinderPace::change(int to, double now) {
  rate_ = to;
  since_ = now;
  runs_ = 0;
  count_ = 0;
}

}  // namespace neontag

// ---- One picture ------------------------------------------------------------------------------------------------

using neontag::Skeleton;

struct nt_finder {
  neontag::PersonFinder rules;
  neontag::FinderPace pace;
  std::vector<neontag::ScoredBox> boxes;
  std::array<Skeleton, NT_MAX_POSES> skeletons;
  /** What the picture before showed, in the camera picture and in pixels. */
  double x = 0, y = 0, w = 1, h = 1, W = 0, H = 0;
  double baseMs = 0;
  int tiles = 0;
  bool cropped = false;
  nt_finder_stats stats{0, 0, 0, 0};
};

namespace {

double smooth(double old, double next) { return old > 0 ? old + 0.2 * (next - old) : next; }

/** Zoom changes what the picture shows: the people known so far move with it. */
void follow(nt_finder &f, double x, double y, double w, double h, double W, double H) {
  if (f.W == W && f.H == H && f.x == x && f.y == y && f.w == w && f.h == h) return;
  if (f.W > 0) f.rules.move((f.w / f.W / w) * W, ((f.x - x) / w) * W, (f.h / f.H / h) * H, ((f.y - y) / h) * H);
  f.x = x;
  f.y = y;
  f.w = w;
  f.h = h;
  f.W = W;
  f.H = H;
}

/** Skeletons as 64-bit numbers. One with a place that is no number is left out: it could not be drawn or hit either. */
int unpack(const float *landmarks, int32_t count, Skeleton *out) {
  int n = 0;
  for (int32_t i = 0; landmarks && i < count && n < NT_MAX_POSES; i++) {
    bool whole = true;
    for (int j = 0; j < NT_NUM_LANDMARKS; j++) {
      const float *l = landmarks + i * NT_LANDMARK_FLOATS + j * 4;
      whole = whole && std::isfinite(l[0]) && std::isfinite(l[1]);
      out[n][j] = {l[0], l[1], l[2], l[3]};
    }
    if (whole) n++;
  }
  return n;
}

}  // namespace

nt_finder *nt_finder_create(void) {
  auto *f = new nt_finder();
  f->boxes.reserve(2 * NT_FINDER_MAX_BOXES);
  return f;
}

void nt_finder_destroy(nt_finder *f) { delete f; }

void nt_finder_reset(nt_finder *f) { f->rules.reset(); }

int32_t nt_finder_start(nt_finder *f, double now, double baseMs, int32_t width, int32_t height, double x, double y, double w, double h) {
  const bool runs = f->pace.next(now);
  f->baseMs = baseMs;
  f->stats.every = f->pace.every();
  f->stats.pose_ms = smooth(f->stats.pose_ms, baseMs);
  f->boxes.clear();
  f->tiles = 0;
  f->cropped = false;
  if (f->pace.every() == 0 || width <= 0 || height <= 0 || !(w > 0) || !(h > 0)) {
    f->rules.reset();
    f->pace.add(now, baseMs, 0, 0, 0);
    return NT_FINDER_OFF;
  }
  follow(*f, x, y, w, h, width, height);
  f->rules.begin(width, height);
  if (!runs) return 0;
  const int which = f->rules.nextTiles();
  f->tiles = (which & 1) + (which >> 1);
  return which;
}

void nt_finder_tile(const nt_finder *f, int32_t i, double out[4]) {
  const neontag::Box t = f->rules.tile(i);
  out[0] = t.x0;
  out[1] = t.y0;
  out[2] = t.width();
  out[3] = t.height();
}

void nt_finder_box(nt_finder *f, int32_t tile, double x0, double y0, double x1, double y1, double score) {
  if (!std::isfinite(x0) || !std::isfinite(y0) || !std::isfinite(x1) || !std::isfinite(y1)) return;
  const neontag::Box t = f->rules.tile(tile);
  neontag::ScoredBox b;
  b.x0 = std::max(0.0, t.x0 + x0 * t.width());
  b.y0 = std::max(0.0, t.y0 + y0 * t.height());
  b.x1 = std::min(f->W, t.x0 + x1 * t.width());
  b.y1 = std::min(f->H, t.y0 + y1 * t.height());
  b.score = score;
  b.tile = tile;
  f->boxes.push_back(b);
}

void nt_finder_look(nt_finder *f, const float *landmarks, int32_t count) {
  f->rules.look(f->boxes, f->skeletons.data(), unpack(landmarks, count, f->skeletons.data()));
}

int32_t nt_finder_next_crop(nt_finder *f, double out[3]) {
  neontag::Square at;
  if (!f->rules.nextCrop(at)) return 0;
  f->cropped = true;
  out[0] = at.x;
  out[1] = at.y;
  out[2] = at.size;
  return 1;
}

int32_t nt_finder_take_crop(nt_finder *f, const float *landmarks, int32_t count) {
  return f->rules.takeCrop(f->skeletons.data(), unpack(landmarks, count, f->skeletons.data())) ? 1 : 0;
}

int32_t nt_finder_finish(nt_finder *f, double now, double searchMs, double closerMs, float *landmarks, nt_person *people) {
  int32_t n = 0;
  for (const neontag::FoundPerson &p : f->rules.finish()) {
    float *out = landmarks + n * NT_LANDMARK_FLOATS;
    for (const neontag::Joint &l : p.landmarks) {
      *out++ = static_cast<float>(l.x);
      *out++ = static_cast<float>(l.y);
      *out++ = static_cast<float>(l.z);
      *out++ = static_cast<float>(l.v);
    }
    people[n++] = {static_cast<float>(p.by), p.readable ? 1.0f : 0.0f, static_cast<float>(p.box.x0 / f->W), static_cast<float>(p.box.y0 / f->H),
                   static_cast<float>(p.box.width() / f->W), static_cast<float>(p.box.height() / f->H)};
  }
  if (f->tiles > 0) f->stats.detector_ms = smooth(f->stats.detector_ms, searchMs / f->tiles);
  if (f->cropped) f->stats.crop_ms = smooth(f->stats.crop_ms, closerMs);
  f->pace.add(now, f->baseMs, searchMs, f->tiles, closerMs);
  return n;
}

void nt_finder_get_stats(const nt_finder *f, nt_finder_stats *out) { *out = f->stats; }

// ---- Pixels -----------------------------------------------------------------------------------------------------

namespace {

constexpr int kMaxSamples = 1024;

/** One line of sample positions: the pixel before, the one after, and the weight of that one (0..256). Weight -1 = over the edge. */
struct Samples {
  int32_t first[kMaxSamples];
  int32_t second[kMaxSamples];
  int32_t weight[kMaxSamples];

  Samples(double start, double length, int32_t count, int32_t size) {
    for (int32_t i = 0; i < count; i++) {
      const double at = start + (i + 0.5) * length / count;
      if (at < 0 || at >= size) {
        weight[i] = -1;
        continue;
      }
      const double p = std::clamp(at - 0.5, 0.0, static_cast<double>(size - 1));
      first[i] = static_cast<int32_t>(p);
      second[i] = std::min(first[i] + 1, size - 1);
      weight[i] = static_cast<int32_t>((p - first[i]) * 256 + 0.5);
    }
  }
};

/** One bilinear sample covers two pixels. */
int32_t samplesPerPixel(double length, int32_t out) {
  const double most = std::min(8, kMaxSamples / out);
  return static_cast<int32_t>(std::clamp(std::ceil(length / out / 2 - 1e-9), 1.0, most));
}

}  // namespace

int32_t nt_cut(const uint8_t *data, int32_t width, int32_t height, int32_t stride, double x, double y, double w, double h, uint8_t *out,
               int32_t outWidth, int32_t outHeight, int32_t outStride) {
  if (!data || !out || width <= 0 || height <= 0 || stride < static_cast<int64_t>(width) * 4 || !std::isfinite(x) || !std::isfinite(y) || !(w > 0) || !(h > 0) ||
      !std::isfinite(w) || !std::isfinite(h) || outWidth <= 0 || outHeight <= 0 || outWidth > kMaxSamples || outHeight > kMaxSamples ||
      outStride < outWidth * 4) {
    return 0;
  }
  const int32_t nx = samplesPerPixel(w, outWidth);
  const int32_t ny = samplesPerPixel(h, outHeight);
  const Samples xs(x, w, nx * outWidth, width);
  const Samples ys(y, h, ny * outHeight, height);
  const uint32_t samples = static_cast<uint32_t>(nx * ny);
  for (int32_t j = 0; j < outHeight; j++) {
    uint8_t *to = out + static_cast<int64_t>(j) * outStride;
    for (int32_t i = 0; i < outWidth; i++, to += 4) {
      uint32_t sum[3] = {0, 0, 0};
      for (int32_t v = j * ny; v < (j + 1) * ny; v++) {
        const int32_t wy = ys.weight[v];
        if (wy < 0) continue;
        const uint8_t *top = data + static_cast<int64_t>(ys.first[v]) * stride;
        const uint8_t *bottom = data + static_cast<int64_t>(ys.second[v]) * stride;
        for (int32_t u = i * nx; u < (i + 1) * nx; u++) {
          const int32_t wx = xs.weight[u];
          if (wx < 0) continue;
          const int32_t a = xs.first[u] * 4;
          const int32_t b = xs.second[u] * 4;
          for (int c = 0; c < 3; c++) {
            const int32_t upper = top[a + c] * (256 - wx) + top[b + c] * wx;
            const int32_t lower = bottom[a + c] * (256 - wx) + bottom[b + c] * wx;
            sum[c] += static_cast<uint32_t>(upper * (256 - wy) + lower * wy + (1 << 15)) >> 16;
          }
        }
      }
      for (int c = 0; c < 3; c++) to[c] = static_cast<uint8_t>((sum[c] + samples / 2) / samples);
      to[3] = 255;
    }
  }
  return 1;
}
