#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_steps = 800000;

static uint64_t step_net_lo(uint64_t lo, uint64_t hi, uint64_t stimulus) {
  int64_t p0 = (int64_t)(lo & 255ULL);
  int64_t p1 = (int64_t)((lo >> 8) & 255ULL);
  int64_t p2 = (int64_t)((lo >> 16) & 255ULL);
  int64_t p3 = (int64_t)((lo >> 24) & 255ULL);
  int64_t p4 = (int64_t)((lo >> 32) & 255ULL);
  int64_t p5 = (int64_t)((lo >> 40) & 255ULL);
  int64_t p6 = (int64_t)((lo >> 48) & 255ULL);
  int64_t p7 = (int64_t)((lo >> 56) & 255ULL);
  int64_t p8 = (int64_t)(hi & 255ULL);
  int64_t p15 = (int64_t)((hi >> 56) & 255ULL);
  uint64_t ev = stimulus & 15ULL;
  int64_t d0 = (p0 > 0 && ev == 0) ? -1 : ((p15 > 1) ? 1 : 0);
  int64_t d1 = (p0 > 0 && ev == 0) ? 1 : ((p1 > 0 && p3 < 12) ? -1 : 0);
  int64_t d2 = (p2 > 0 && p4 > 0) ? -1 : ((p1 > 0) ? 1 : 0);
  int64_t d3 = (p1 > 0 && p3 < 12) ? 1 : ((p3 > 2 && ev == 3) ? -2 : 0);
  int64_t d4 = (p4 > 0 && (stimulus & 3ULL) == 1) ? -1 : ((p2 > 1) ? 1 : 0);
  int64_t d5 = (p5 > 0 && p6 > 0) ? -1 : ((p4 > 0) ? 1 : 0);
  int64_t d6 = (p6 > 0 && ev == 6) ? -1 : ((p5 > 0) ? 1 : 0);
  int64_t d7 = (p7 > 1 && p8 < 10) ? -1 : ((p6 > 0) ? 1 : 0);
  return ((uint64_t)(p0 + d0) & 255ULL) |
         (((uint64_t)(p1 + d1) & 255ULL) << 8) |
         (((uint64_t)(p2 + d2) & 255ULL) << 16) |
         (((uint64_t)(p3 + d3) & 255ULL) << 24) |
         (((uint64_t)(p4 + d4) & 255ULL) << 32) |
         (((uint64_t)(p5 + d5) & 255ULL) << 40) |
         (((uint64_t)(p6 + d6) & 255ULL) << 48) |
         (((uint64_t)(p7 + d7) & 255ULL) << 56);
}

static uint64_t step_net_hi(uint64_t lo, uint64_t hi, uint64_t stimulus) {
  int64_t p7 = (int64_t)((lo >> 56) & 255ULL);
  int64_t p8 = (int64_t)(hi & 255ULL);
  int64_t p9 = (int64_t)((hi >> 8) & 255ULL);
  int64_t p10 = (int64_t)((hi >> 16) & 255ULL);
  int64_t p11 = (int64_t)((hi >> 24) & 255ULL);
  int64_t p12 = (int64_t)((hi >> 32) & 255ULL);
  int64_t p13 = (int64_t)((hi >> 40) & 255ULL);
  int64_t p14 = (int64_t)((hi >> 48) & 255ULL);
  int64_t p15 = (int64_t)((hi >> 56) & 255ULL);
  uint64_t ev = stimulus & 15ULL;
  int64_t d8 = (p7 > 1 && p8 < 10) ? 1 : ((p8 > 0 && p9 > 0) ? -1 : 0);
  int64_t d9 = (p9 > 0 && ev == 9) ? -1 : ((p8 > 1) ? 1 : 0);
  int64_t d10 = (p10 > 0 && p11 < 8) ? -1 : ((p9 > 0) ? 1 : 0);
  int64_t d11 = (p10 > 0 && p11 < 8) ? 1 : ((p11 > 2 && p12 > 0) ? -1 : 0);
  int64_t d12 = (p12 > 0 && (stimulus & 7ULL) == 5) ? -1 : ((p11 > 1) ? 1 : 0);
  int64_t d13 = (p13 > 0 && p14 > 0) ? -1 : ((p12 > 0) ? 1 : 0);
  int64_t d14 = (p14 > 1 && ev == 14) ? -1 : ((p13 > 0) ? 1 : 0);
  int64_t d15 = (p15 > 1) ? -2 : ((p14 > 0) ? 1 : 0);
  return ((uint64_t)(p8 + d8) & 255ULL) |
         (((uint64_t)(p9 + d9) & 255ULL) << 8) |
         (((uint64_t)(p10 + d10) & 255ULL) << 16) |
         (((uint64_t)(p11 + d11) & 255ULL) << 24) |
         (((uint64_t)(p12 + d12) & 255ULL) << 32) |
         (((uint64_t)(p13 + d13) & 255ULL) << 40) |
         (((uint64_t)(p14 + d14) & 255ULL) << 48) |
         (((uint64_t)(p15 + d15) & 255ULL) << 56);
}

int main(void) {
  int64_t steps = g_steps;
  uint64_t seed = 123456789ULL;
  uint64_t lo = 282578800148737ULL;
  uint64_t hi = 282578800148737ULL;
  uint64_t acc = 0;
  for (int64_t t = 0; t < steps; t++) {
    uint64_t ns = (seed * 1103515245ULL + 12345ULL) & 2147483647ULL;
    uint64_t stim = ns >> 16;
    uint64_t nlo = step_net_lo(lo, hi, stim);
    uint64_t nhi = step_net_hi(lo, hi, stim);
    acc = (acc * 13ULL + (nlo ^ (nhi >> 7))) ^ ((acc >> 23) ^ stim);
    seed = ns;
    lo = nlo;
    hi = nhi;
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
