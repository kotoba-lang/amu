#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_headers = 6000;

static uint64_t step_lcg(uint64_t s) {
  return (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
}

static uint64_t scan_header(uint64_t init_seed) {
  uint64_t s = init_seed;
  uint64_t cksum = 0;
  uint64_t fnv = (uint64_t)(-3750763034362895579LL);
  for (int i = 0; i < 512; i++) {
    s = step_lcg(s);
    uint64_t raw_byte = (s >> 16) & 255ULL;
    uint64_t eff_byte = (i >= 148 && i < 156) ? 32ULL : raw_byte;
    cksum += eff_byte;
    if (i < 64) {
      fnv = (fnv ^ (48ULL + (raw_byte & 63ULL))) * 1099511628211ULL;
    }
  }
  return (cksum * 65537ULL + fnv) ^ (fnv >> 17);
}

int main(void) {
  int64_t headers = g_headers;
  uint64_t acc = 0;
  for (int64_t hdr = 0; hdr < headers; hdr++) {
    uint64_t h = scan_header((uint64_t)(4099 + hdr * 104729));
    acc = (acc * 17ULL + h) ^ (h >> 13);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
