#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_ticks = 2000000;

static int64_t next_state(int64_t st, int64_t ev, int64_t timer, int64_t fault) {
  if (st == 0) {
    return (ev == 1) ? 1 : ((ev == 7) ? 6 : 0);
  } else if (st == 1) {
    return (timer > 8) ? 2 : ((ev == 0) ? 0 : 1);
  } else if (st == 2) {
    return (ev == 3) ? 3 : ((ev == 6) ? 5 : ((ev == 0) ? 1 : 2));
  } else if (st == 3) {
    return (fault > 4 || ev == 7) ? 6 : ((ev == 2) ? 4 : 3);
  } else if (st == 4) {
    return (timer > 12) ? 2 : ((ev == 5) ? 5 : 4);
  } else if (st == 5) {
    return (ev == 1) ? 2 : ((ev == 0) ? 0 : 5);
  } else if (st == 6) {
    return (ev == 4) ? 7 : 6;
  } else {
    return (timer > 5) ? 0 : 7;
  }
}

int main(void) {
  int64_t ticks = g_ticks;
  uint64_t seed = 2463534242ULL;
  int64_t st = 0;
  int64_t timer = 0;
  int64_t fault = 0;
  uint64_t acc = 0;
  for (int64_t tick = 0; tick < ticks; tick++) {
    uint64_t s1 = seed ^ (seed << 13);
    uint64_t s2 = s1 ^ (s1 >> 17);
    uint64_t ns = (s2 ^ (s2 << 5)) & 4294967295ULL;
    int64_t ev = (int64_t)(ns & 7ULL);
    int64_t nst = next_state(st, ev, timer, fault);
    int64_t ntimer = (nst == st) ? ((timer + 1) & 31) : 0;
    int64_t nfault = (nst == 6) ? (fault + 1) : ((nst == 0) ? 0 : fault);
    uint64_t obs = (uint64_t)(nst * 97 + ntimer * 13 + nfault);
    acc = (acc * 7ULL + obs) ^ (acc >> 29);
    seed = ns;
    st = nst;
    timer = ntimer;
    fault = nfault;
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
