// The rules of the person finder in C++, a twin of client/src/ar/personFinder.ts: change both together. The reasons are explained there.
// Checked with the same pictures (client/src/ar/personFinder.cases.json) by mobile/__tests__/nativeFinder.test.ts. The apps use the plain C
// functions of neontag_finder.h. Places are pixels of the analysed picture, landmarks 0..1 of it.

#pragma once

// Swift's package manager shows every header in this folder to Swift, which must not see C++.
#ifdef __cplusplus

#include <array>
#include <vector>

#include "neontag_frame.h"

namespace neontag {

struct Box {
  double x0;
  double y0;
  double x1;
  double y1;
  double width() const { return x1 - x0; }
  double height() const { return y1 - y0; }
};

struct ScoredBox : Box {
  double score;
  int tile;
};

struct Square {
  double x;
  double y;
  double size;
};

struct Joint {
  double x;
  double y;
  double z;
  double v;
};

using Skeleton = std::array<Joint, NT_NUM_LANDMARKS>;

/** The values of NT_FOUND_*. */
enum class FoundBy { kSkeleton = NT_FOUND_SKELETON, kCrop = NT_FOUND_CROP, kBox = NT_FOUND_BOX };

struct FoundPerson {
  Skeleton landmarks;
  FoundBy by;
  Box box;
  bool readable;
};

class PersonFinder {
 public:
  PersonFinder();

  void reset();
  void move(double ax, double bx, double ay, double by);
  void begin(double W, double H);
  int nextTiles();
  Box tile(int i) const;
  /** At most NT_MAX_POSES skeletons. */
  void look(const std::vector<ScoredBox> &found, const Skeleton *skeletons, int count);
  bool nextCrop(Square &at);
  /** Changes the skeletons to the whole picture in place. */
  bool takeCrop(Skeleton *skeletons, int count);
  /** Valid until the next call. */
  const std::vector<FoundPerson> &finish();

 private:
  /** cut: cut off by the edge of its tile. */
  struct TileBox : Box {
    int tile = 0;
    bool cut = false;
  };
  /** tile: of the last box. */
  struct Person : TileBox {
    int seen = 0;
    int boxed = 0;
    int posed = 0;
    int boxes = 0;
    /** The last box was a part that does not say where the rest is: the box is an older, whole one. */
    bool old = false;
    /** Skeleton of this picture, in fresh_. */
    const Skeleton *fresh = nullptr;
    FoundBy by = FoundBy::kBox;
    std::array<double, 2 * NT_NUM_LANDMARKS> body{};
    int side = 1;
    int tried = 0;
    int fails = 0;
  };
  struct Candidate : TileBox {
    double score;
    bool used;
  };

  bool inTile(const Box &b, int i) const;
  void takeBoxes(const std::vector<ScoredBox> &found);
  static void join(TileBox &a, const Box &b);
  bool isRest(const TileBox &a, const TileBox &b) const;
  void takeBox(Person &p, const Candidate &b);
  void follow(Person &p, const TileBox &b) const;
  static bool byPose(const Person &p) { return p.fresh && p.by == FoundBy::kSkeleton; }
  bool isPart(const Person &p, const Person &q) const;
  Person *ownerOf(const Skeleton &s, int round);
  template <typename Free>
  Person *nearest(const Box &b, Free free);
  Person &add(const Box &b);
  void takeSkeleton(Person &p, const Skeleton *s, FoundBy by);
  void guess(const Person &p, Skeleton &out) const;
  bool isHidden(const Person &p) const;
  Joint middle(const Skeleton &s) const;
  double torso(const Skeleton &s) const;
  bool isSame(const Skeleton &a, const Skeleton &b) const;
  bool covers(const Skeleton &s, const Box &b) const;
  Box extent(const Skeleton &s, double minV, int few) const;
  Box boxOf(const Skeleton &s) const;

  std::vector<Person> people_;
  std::vector<Person> kept_;
  std::vector<Candidate> list_;
  std::vector<Candidate> chosen_;
  std::vector<FoundPerson> out_;
  /** Skeletons of this picture; the last place is for the one from the crop. */
  std::array<Skeleton, NT_MAX_POSES + 1> fresh_{};
  int k_ = 0;
  double W_ = 1;
  double H_ = 1;
  int tiles_ = 1;
  int lastTile_ = -1;
  bool repeated_ = false;
  int searched_ = 0;
  int keep_;
  /** Index of the person of the crop, -1 = none. */
  int cropOf_ = -1;
  Square crop_{};
};

class FinderPace {
 public:
  FinderPace();

  /** 1, 2, 3 = the detector runs in every such picture, 0 = not at all. */
  int every() const { return rate_; }
  bool next(double now);
  void add(double now, double baseMs, double detectorMs, int tiles, double cropMs);

 private:
  double cost(int n) const { return base_ + detector_ / n + crop_; }
  int best(double room) const;
  void change(int to, double now);

  int rate_ = 2;
  int count_ = 0;
  int runs_ = 0;
  bool started_ = false;
  double since_ = 0;
  double offMs_;
  double base_ = 0;
  double detector_ = 0;
  double crop_ = 0;
};

}  // namespace neontag

#endif
