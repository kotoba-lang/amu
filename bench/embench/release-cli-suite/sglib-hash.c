#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 3000;

static int64_t hash_key(uint64_t k) { return (int64_t)(((k * 2654435761ULL) >> 24) & 255ULL); }

static void hash_insert(int64_t *tbl, int64_t key) {
  int64_t slot = hash_key((uint64_t)key);
  for (int steps = 0; steps < 256; steps++) {
    if (tbl[slot] == 0) {
      tbl[slot] = key;
      return;
    }
    slot = (slot + 1) & 255;
  }
}

static int64_t hash_find(const int64_t *tbl, int64_t key) {
  int64_t slot = hash_key((uint64_t)key);
  for (int steps = 0; steps < 256; steps++) {
    int64_t cur = tbl[slot];
    if (cur == 0) return -1;
    if (cur == key) return slot;
    slot = (slot + 1) & 255;
  }
  return -1;
}

static int64_t bsearch_key(const int64_t *sorted, int64_t key) {
  int64_t lo = 0;
  int64_t hi = 255;
  while (lo <= hi) {
    int64_t mid = (int64_t)(((uint64_t)(lo + hi)) >> 1);
    int64_t cur = sorted[mid];
    if (cur == key) return mid;
    if (cur < key) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return -1;
}

int main(void) {
  int64_t sorted[256];
  int64_t val = 17;
  for (int i = 0; i < 256; i++) {
    val += 3 + ((i * 13) & 15);
    sorted[i] = val;
  }
  int64_t htbl[256];
  for (int i = 0; i < 256; i++) htbl[i] = 0;
  for (int i = 0; i < 192; i++) hash_insert(htbl, sorted[i]);

  int64_t rounds = g_rounds;
  uint64_t acc = 0;
  for (int64_t r = 0; r < rounds; r++) {
    uint64_t s = 0;
    for (int64_t q = 0; q < 256; q++) {
      int64_t idx = (q * 7 + r) & 255;
      int64_t key = sorted[idx] + ((r + q) & 1);
      int64_t hf = hash_find(htbl, key);
      int64_t bf = bsearch_key(sorted, key);
      s = s * 13ULL + (uint64_t)(hf + bf * 3);
    }
    acc = (acc * 31ULL + s) ^ (s >> 9);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
