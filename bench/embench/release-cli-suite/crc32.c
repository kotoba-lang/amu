#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 2000;

static uint64_t table_entry(uint64_t idx) {
  uint64_t c = idx;
  for (int k = 0; k < 8; k++) {
    uint64_t shifted = c >> 1;
    if ((c & 1ULL) == 1ULL) {
      c = shifted ^ 3988292384ULL;
    } else {
      c = shifted;
    }
  }
  return c;
}

static uint64_t step_seed(uint64_t seed) {
  return (seed * 1103515245ULL + 12345ULL) & 2147483647ULL;
}

static uint64_t crc_round(const uint64_t *tbl, uint64_t init_seed) {
  uint64_t seed = init_seed;
  uint64_t crc = 4294967295ULL;
  for (int i = 0; i < 1024; i++) {
    uint64_t next = step_seed(seed);
    uint64_t byte = (next >> 16) & 255ULL;
    uint64_t idx = (crc ^ byte) & 255ULL;
    crc = tbl[idx] ^ (crc >> 8);
    seed = next;
  }
  return (~crc) & 4294967295ULL;
}

int main(void) {
  uint64_t tbl[256];
  for (uint64_t i = 0; i < 256; i++) {
    tbl[i] = table_entry(i);
  }
  int64_t rounds = g_rounds;
  uint64_t acc = 0;
  for (int64_t r = 0; r < rounds; r++) {
    uint64_t c = crc_round(tbl, (uint64_t)(r * 17));
    acc = (acc * 31ULL + c) ^ (c >> 7);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
