#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 120;

static void build_array(int64_t *arr, uint64_t seed, int n) {
  uint64_t s = seed;
  for (int i = 0; i < n; i++) {
    s = (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
    arr[i] = (int64_t)((s >> 11) & 65535ULL);
  }
}

static void shell_sort(int64_t *arr, int n) {
  for (int gap = n >> 1; gap > 0; gap >>= 1) {
    for (int i = gap; i < n; i++) {
      int64_t key = arr[i];
      int j = i;
      while (j >= gap && arr[j - gap] > key) {
        arr[j] = arr[j - gap];
        j -= gap;
      }
      arr[j] = key;
    }
  }
}

static uint64_t vec_checksum(const int64_t *arr, int n) {
  uint64_t acc = 0;
  for (int i = 0; i < n; i++) {
    acc = acc * 131ULL + (uint64_t)arr[i];
  }
  return acc;
}

int main(void) {
  int64_t rounds = g_rounds;
  int64_t arr[32];
  uint64_t acc = 0;
  for (int64_t r = 0; r < rounds; r++) {
    build_array(arr, (uint64_t)(101 + r * 7919), 32);
    shell_sort(arr, 32);
    uint64_t cs = vec_checksum(arr, 32);
    acc = (acc + cs) ^ (cs >> 11);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
