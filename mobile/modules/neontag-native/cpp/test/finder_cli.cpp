// Host program of mobile/__tests__/nativeFinder.test.ts: plays pictures through the C++ person finder. Not in the app.
// Numbers from standard input, results as JSON. finder_cli.cpp reads what serializeFinder() and serializePace() in the test write.

#include <cstdio>
#include <iostream>

#include "../neontag_finder_rules.h"

using namespace neontag;

namespace {

double number() {
  double v = 0;
  std::cin >> v;
  return v;
}

int whole() { return static_cast<int>(number()); }

std::vector<Skeleton> skeletons() {
  std::vector<Skeleton> out(static_cast<size_t>(whole()));
  for (Skeleton &s : out) {
    // 32-bit numbers, as MediaPipe has.
    for (Joint &l : s) l = {static_cast<float>(number()), static_cast<float>(number()), static_cast<float>(number()), static_cast<float>(number())};
  }
  return out;
}

void playFinder() {
  PersonFinder finder;
  const double W = number();
  const double H = number();
  const int pictures = whole();
  printf("[");
  for (int k = 0; k < pictures; k++) {
    if (whole()) finder.reset();
    if (whole()) {
      const double ax = number(), bx = number(), ay = number(), by = number();
      finder.move(ax, bx, ay, by);
    }
    finder.begin(W, H);
    const int tiles = whole() ? finder.nextTiles() : 0;
    std::vector<ScoredBox> boxes;
    for (int n = whole(); n > 0; n--) {
      ScoredBox b;
      b.tile = whole();
      b.x0 = number();
      b.y0 = number();
      b.x1 = number();
      b.y1 = number();
      b.score = number();
      if (tiles & (1 << b.tile)) boxes.push_back(b);
    }
    const std::vector<Skeleton> seen = skeletons();
    std::vector<Skeleton> closer = skeletons();
    finder.look(boxes, seen.data(), static_cast<int>(seen.size()));
    Square at;
    printf("%s{\"tiles\":%d,\"crop\":", k ? "," : "", tiles);
    if (finder.nextCrop(at)) {
      printf("[%.0f,%.0f,%.0f]", at.x, at.y, at.size);
      finder.takeCrop(closer.data(), static_cast<int>(closer.size()));
    } else {
      printf("null");
    }
    printf(",\"people\":[");
    const char *names[] = {"skeleton", "crop", "box"};
    bool first = true;
    for (const FoundPerson &p : finder.finish()) {
      printf("%s[\"%s\",%s,[%.9f,%.9f,%.9f,%.9f],[", first ? "" : ",", names[static_cast<int>(p.by)], p.readable ? "true" : "false", p.box.x0, p.box.y0,
             p.box.x1, p.box.y1);
      first = false;
      for (const int i : {0, 11, 12, 23, 24}) printf("%s%.9f,%.9f", i ? "," : "", p.landmarks[i].x * W, p.landmarks[i].y * H);
      printf("]]");
    }
    printf("]}");
  }
  printf("]\n");
}

void playPace() {
  FinderPace pace;
  double now = 1000;
  const int steps = whole();
  printf("[");
  for (int k = 0; k < steps; k++) {
    const int pictures = whole();
    const double gap = number(), base = number(), detector = number(), crop = number();
    for (int i = 0; i < pictures; i++) {
      now += gap;
      const bool runs = pace.next(now);
      pace.add(now, base, runs ? detector : 0, runs ? 1 : 0, pace.every() > 0 ? crop : 0);
    }
    printf("%s%d", k ? "," : "", pace.every());
  }
  printf("]\n");
}

}  // namespace

int main() {
  std::ios::sync_with_stdio(false);
  char kind;
  while (std::cin >> kind) {
    if (kind == 'F') playFinder();
    else if (kind == 'P') playPace();
    else return 2;
    if (!std::cin) return 3;
  }
  return 0;
}
