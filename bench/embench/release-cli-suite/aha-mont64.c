#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 200000;

static uint64_t mulu64_hi(uint64_t u, uint64_t v) {
  uint64_t u0 = u & 4294967295ULL;
  uint64_t u1 = u >> 32;
  uint64_t v0 = v & 4294967295ULL;
  uint64_t v1 = v >> 32;
  uint64_t t0 = u0 * v0;
  uint64_t k0 = t0 >> 32;
  uint64_t t1 = u1 * v0 + k0;
  uint64_t w1 = t1 & 4294967295ULL;
  uint64_t w2 = t1 >> 32;
  uint64_t t2 = u0 * v1 + w1;
  uint64_t k1 = t2 >> 32;
  return (u1 * v1 + w2) + k1;
}

static uint64_t modul64(uint64_t high, uint64_t low, uint64_t divisor) {
  uint64_t x = high;
  uint64_t y = low;
  for (int i = 0; i < 64; i++) {
    uint64_t sign = (uint64_t)((int64_t)x >> 63);
    uint64_t next_x = (x << 1) | (y >> 63);
    uint64_t next_y = y << 1;
    if ((next_x | sign) >= divisor) {
      x = next_x - divisor;
      y = next_y + 1ULL;
    } else {
      x = next_x;
      y = next_y;
    }
  }
  return x;
}

static uint64_t xbin_mprime(uint64_t half_r, uint64_t m) {
  uint64_t a = half_r;
  uint64_t u = 1ULL;
  uint64_t v = 0ULL;
  while (a != 0ULL) {
    uint64_t next_a = a >> 1;
    if ((u & 1ULL) == 0ULL) {
      u >>= 1;
      v >>= 1;
    } else {
      u = ((u ^ m) >> 1) + (u & m);
      v = (v >> 1) + half_r;
    }
    a = next_a;
  }
  return v;
}

static uint64_t montmul(uint64_t abar, uint64_t bbar, uint64_t m, uint64_t mprime) {
  uint64_t thi = mulu64_hi(abar, bbar);
  uint64_t tlo = abar * bbar;
  uint64_t tm = tlo * mprime;
  uint64_t tmmhi = mulu64_hi(tm, m);
  uint64_t tmmlo = tm * m;
  uint64_t ulo = tlo + tmmlo;
  bool carried = ulo < tlo;
  uint64_t uhi = carried ? (thi + tmmhi + 1ULL) : (thi + tmmhi);
  bool overflow = (uhi < thi) || (uhi == thi && carried);
  return (overflow || uhi >= m) ? (uhi - m) : uhi;
}

int main(void) {
  uint64_t m = (uint64_t)(-366962936819156833LL);
  uint64_t hr = 0x8000000000000000ULL;
  uint64_t mprime = xbin_mprime(hr, m);
  uint64_t x = modul64(380896260630216687ULL, 0ULL, m);
  uint64_t y = modul64(1473642379452024179ULL, 0ULL, m);
  int64_t rounds = g_rounds;
  uint64_t acc = 0;
  for (int64_t r = 0; r < rounds; r++) {
    uint64_t p0 = montmul(x, y, m, mprime);
    uint64_t p1 = montmul(p0, p0, m, mprime);
    uint64_t p2 = montmul(p1, p1, m, mprime);
    x = p2;
    y = y ^ p0;
    acc = (acc + p2) ^ (p1 >> 13);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
