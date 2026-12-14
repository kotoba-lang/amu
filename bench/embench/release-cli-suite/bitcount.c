#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_iters = 8000000;

static uint64_t popcount64(uint64_t x) {
  uint64_t a = x - ((x >> 1) & 6148914691236517205ULL);
  uint64_t b = (a & 3689348814741910323ULL) + ((a >> 2) & 3689348814741910323ULL);
  uint64_t c = (b + (b >> 4)) & 1085102592571150095ULL;
  uint64_t d = c + (c >> 8);
  uint64_t e = d + (d >> 16);
  uint64_t f = e + (e >> 32);
  return f & 127ULL;
}

static uint64_t mix64(uint64_t z0) {
  uint64_t z1 = (z0 ^ (z0 >> 30)) * (uint64_t)(-4658895280553007687LL);
  uint64_t z2 = (z1 ^ (z1 >> 27)) * (uint64_t)(-7723592293110705685LL);
  return z2 ^ (z2 >> 31);
}

int main(void) {
  int64_t iters = g_iters;
  uint64_t state = 81985529216486895ULL;
  uint64_t acc = 0;
  for (int64_t i = 0; i < iters; i++) {
    state += (uint64_t)(-7046029254386353131LL);
    uint64_t mixed = mix64(state);
    uint64_t bits = popcount64(mixed);
    acc = acc * 3ULL + bits;
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
