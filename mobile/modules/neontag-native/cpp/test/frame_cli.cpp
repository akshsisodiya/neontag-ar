// Host program of mobile/__tests__/nativeFrame.test.ts: reads test cases, writes the encoded frames. Not in the app.

#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <vector>

#include "../neontag_frame.h"

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  std::ifstream in(argv[1], std::ios::binary);
  const std::vector<char> bytes((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  std::ofstream out(argv[2], std::ios::binary);
  const char *p = bytes.data();
  const char *end = p + bytes.size();
  while (p < end) {
    const auto *head = reinterpret_cast<const int32_t *>(p);
    const int32_t count = head[6];
    const nt_image image{reinterpret_cast<const uint8_t *>(p) + 28 + count * NT_LANDMARK_FLOATS * 4,
                         head[0], head[1], head[2], 4, head[3], head[4], head[5]};
    const std::vector<float> landmarks(reinterpret_cast<const float *>(p + 28),
                                       reinterpret_cast<const float *>(p + 28) + count * NT_LANDMARK_FLOATS);
    const nt_frame_header header{3, 1234.5, 1280, 720, 0.25, 0.125, 0.5, 0.75, 17.25, 1};
    uint8_t frame[NT_FRAME_CAPACITY];
    if (nt_write_frame(frame, 10, &header, landmarks.data(), count, &image) != 0) return 3;
    const auto size = static_cast<int32_t>(nt_write_frame(frame, sizeof(frame), &header, landmarks.data(), count, &image));
    out.write(reinterpret_cast<const char *>(&size), 4);
    out.write(reinterpret_cast<const char *>(frame), size);
    p += 28 + count * NT_LANDMARK_FLOATS * 4 + head[2] * head[1];
  }
  return out.good() ? 0 : 1;
}
