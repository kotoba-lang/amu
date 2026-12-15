#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_frames = 4000;

static uint64_t step_lcg(uint64_t s) {
  return (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
}

static int64_t fir_tap(const int64_t *sig, const int64_t *coeffs, int64_t base, int64_t bias) {
  uint64_t sum = 0;
  for (int64_t t = 0; t < 16; t++) {
    int64_t idx = (base + t) & 127;
    uint64_t s = (uint64_t)(sig[idx] + bias);
    uint64_t c = (uint64_t)coeffs[t];
    sum += s * c;
  }
  return (int64_t)sum;
}

static uint64_t fir_frame(const int64_t *sig, const int64_t *coeffs, int64_t phase, int64_t bias) {
  uint64_t acc = 0;
  for (int64_t i = 0; i < 112; i++) {
    int64_t y = fir_tap(sig, coeffs, i + phase, bias);
    uint64_t scaled = (uint64_t)(y >> 6);
    acc = (acc * 17ULL + scaled) ^ (((uint64_t)y) >> 11);
  }
  return acc;
}

int main(void) {
  const int64_t coeffs[16] = {3, -7, 15, -29, 53, -97, 181, 317, 317, 181, -97, 53, -29, 15, -7, 3};
  int64_t sig[128];
  uint64_t s = 1337ULL;
  for (int i = 0; i < 128; i++) {
    s = step_lcg(s);
    sig[i] = (int64_t)(((s >> 12) & 1023ULL) - 512ULL);
  }
  int64_t frames = g_frames;
  uint64_t acc = 0;
  for (int64_t f = 0; f < frames; f++) {
    int64_t phase = (f * 5) & 127;
    int64_t bias = (f & 31) - 16;
    uint64_t y = fir_frame(sig, coeffs, phase, bias);
    acc = (acc * 31ULL + y) ^ (y >> 9);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
