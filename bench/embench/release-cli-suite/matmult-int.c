#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_rounds = 2000;

static int64_t next_seed(int64_t seed) {
  int64_t value = seed * 133 + 81;
  return value - (value / 8095) * 8095;
}

static int64_t advance_seed(int64_t seed, int64_t count) {
  int64_t s = seed;
  for (int64_t i = 0; i < count; i++) {
    s = next_seed(s);
  }
  return s;
}

static void make_matrix(int64_t *out, int64_t seed) {
  int64_t s = seed;
  for (int i = 0; i < 400; i++) {
    s = next_seed(s);
    out[i] = s;
  }
}

static uint64_t matmult_checksum(const int64_t *a, const int64_t *b, int shift) {
  uint64_t total = 0;
  for (int row = 0; row < 20; row++) {
    uint64_t row_sum = 0;
    int row_off = row * 20;
    for (int col = 0; col < 20; col++) {
      uint64_t cell = 0;
      for (int k = 0; k < 20; k++) {
        int b_row = k + shift;
        if (b_row >= 20) b_row -= 20;
        cell += (uint64_t)a[row_off + k] * (uint64_t)b[b_row * 20 + col];
      }
      row_sum += cell;
    }
    total += row_sum;
  }
  return total;
}

int main(void) {
  int64_t a[400];
  int64_t b[400];
  make_matrix(a, 0);
  make_matrix(b, advance_seed(0, 400));
  int64_t rounds = g_rounds;
  int shift = 0;
  uint64_t acc = 0;
  for (int64_t r = 0; r < rounds; r++) {
    acc += matmult_checksum(a, b, shift);
    shift = (shift == 19) ? 0 : (shift + 1);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
