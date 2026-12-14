#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_limit = 300000;

static bool is_prime(int64_t n) {
  if (n < 2) return false;
  if (n == 2) return true;
  if ((n & 1) == 0) return false;
  for (int64_t d = 3; d * d <= n; d += 2) {
    int64_t q = n / d;
    if (q * d == n) return false;
  }
  return true;
}

int main(void) {
  int64_t limit = g_limit;
  int64_t cnt = 0;
  uint64_t checksum = 0;
  for (int64_t n = 2; n <= limit; n++) {
    if (is_prime(n)) {
      checksum = (checksum + (uint64_t)n) ^ ((uint64_t)cnt * 131ULL);
      cnt++;
    }
  }
  uint64_t out = (uint64_t)cnt * 1000000007ULL + checksum;
  printf("%" PRId64 "\n", (int64_t)out);
  return 0;
}
