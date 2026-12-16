#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_frames = 12000;

static uint64_t rs_syndrome(const uint64_t *gf_exp, const uint64_t *gf_log, const uint64_t *pool,
                            int base, uint64_t alpha_log) {
  uint64_t s = 0;
  for (int i = 0; i < 32; i++) {
    uint64_t m = pool[(base + i) & 255];
    uint64_t mul = (s == 0) ? 0ULL : gf_exp[gf_log[s] + alpha_log];
    s = mul ^ m;
  }
  return s;
}

static uint64_t frame_ecc(const uint64_t *gf_exp, const uint64_t *gf_log, const uint64_t *pool,
                          int base) {
  uint64_t acc = 0;
  for (int j = 0; j < 8; j++) {
    uint64_t syn = rs_syndrome(gf_exp, gf_log, pool, base, (uint64_t)j);
    acc = (acc << 8) ^ syn;
  }
  return acc;
}

int main(void) {
  uint64_t gf_exp[512];
  uint64_t gf_log[256];
  uint64_t pool[256];
  uint64_t x = 1;
  for (int i = 0; i < 512; i++) {
    gf_exp[i] = x;
    uint64_t s = x << 1;
    x = (s >= 256) ? (s ^ 285ULL) : s;
  }
  for (int i = 0; i < 256; i++) {
    gf_log[i] = 0;
  }
  for (int i = 0; i < 255; i++) {
    gf_log[gf_exp[i]] = (uint64_t)i;
  }
  uint64_t seed = 313ULL;
  for (int i = 0; i < 256; i++) {
    uint64_t ns = (seed * 1103515245ULL + 12345ULL) & 2147483647ULL;
    pool[i] = (ns >> 16) & 255ULL;
    seed = ns;
  }
  int64_t frames = g_frames;
  uint64_t acc = 0;
  for (int64_t f = 0; f < frames; f++) {
    uint64_t s = frame_ecc(gf_exp, gf_log, pool, (int)((f * 19) & 255));
    acc = (acc * 131ULL + s) ^ (s >> 17);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
