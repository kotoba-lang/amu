#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 120000;

static int64_t mod_inv(int64_t a0, int64_t m) {
  int64_t t = 0;
  int64_t newt = 1;
  int64_t r = m;
  int64_t newr = a0;
  while (newr != 0) {
    int64_t q = r / newr;
    int64_t nt = (int64_t)((uint64_t)t - (uint64_t)q * (uint64_t)newt);
    int64_t nr = r - q * newr;
    t = newt;
    newt = nt;
    r = newr;
    newr = nr;
  }
  return t < 0 ? t + m : t;
}

static uint64_t tri_solve(int64_t x0, int64_t x1, int64_t x2, int64_t x3) {
  int64_t y0 = x0;
  int64_t y1 = (int64_t)((uint64_t)x1 - 3ULL * (uint64_t)y0);
  int64_t y2 = (int64_t)((uint64_t)x2 - 5ULL * (uint64_t)y0 - 2ULL * (uint64_t)y1);
  int64_t y3 = (int64_t)((uint64_t)x3 - 7ULL * (uint64_t)y0 - 4ULL * (uint64_t)y1 - 3ULL * (uint64_t)y2);
  int64_t z3 = y3 / 11;
  int64_t z2 = (int64_t)((uint64_t)y2 - 2ULL * (uint64_t)z3) / 7;
  int64_t z1 = (int64_t)((uint64_t)y1 - 3ULL * (uint64_t)z2 - 5ULL * (uint64_t)z3) / 5;
  int64_t z0 = (int64_t)((uint64_t)y0 - 2ULL * (uint64_t)z1 - 3ULL * (uint64_t)z2 - 4ULL * (uint64_t)z3);
  return ((uint64_t)z0 * 131ULL + (uint64_t)z1 * 17ULL) ^ ((uint64_t)z2 * 29ULL + (uint64_t)z3);
}

int main(void) {
  const int64_t modulus = 1000000007LL;
  int64_t rounds = g_rounds;
  uint64_t acc = 0;
  for (int64_t i = 1; i <= rounds; i++) {
    int64_t v = i * 48271LL + 13LL;
    int64_t a = 1LL + (v - (v / (modulus - 1LL)) * (modulus - 1LL));
    int64_t inv = mod_inv(a, modulus);
    uint64_t ts = tri_solve(a, inv, (int64_t)((uint64_t)a + (uint64_t)i), (int64_t)((uint64_t)inv - (uint64_t)i));
    acc = (acc * 13ULL + (uint64_t)inv) ^ ts;
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
