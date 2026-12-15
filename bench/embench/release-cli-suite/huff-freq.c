#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_frames = 2000;

static void build_freq(int64_t *v, uint64_t seed) {
  uint64_t s = seed;
  for (int i = 0; i < 32; i++) {
    s = (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
    int64_t w = 1 + (int64_t)((s >> 13) & 255ULL);
    v[i] = w + i * 7;
  }
}

static int find_min_idx(const int64_t *v, int n, int skip) {
  int best_i = -1;
  int64_t best_v = 9223372036854775807LL;
  for (int i = 0; i < n; i++) {
    int64_t val = v[i];
    if (i != skip && val > 0 && val < best_v) {
      best_i = i;
      best_v = val;
    }
  }
  return best_i;
}

static uint64_t huffman_cost(int64_t *v) {
  uint64_t total = 0;
  for (int step = 0; step < 31; step++) {
    int i1 = find_min_idx(v, 32, -1);
    int i2 = find_min_idx(v, 32, i1);
    int64_t merged = v[i1] + v[i2];
    v[i1] = merged;
    v[i2] = 0;
    total += (uint64_t)merged;
  }
  return total;
}

int main(void) {
  int64_t frames = g_frames;
  int64_t freq[32];
  uint64_t acc = 0;
  for (int64_t f = 0; f < frames; f++) {
    build_freq(freq, (uint64_t)(997 + f * 7919));
    uint64_t cost = huffman_cost(freq);
    acc = (acc * 31ULL + cost) ^ (cost >> 5);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
