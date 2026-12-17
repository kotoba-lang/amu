#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_blocks = 640;

static void build_coef_pool(const int64_t *q, int64_t *pool) {
  uint64_t s = 918273ULL;
  for (int i = 0; i < 256; i++) {
    uint64_t ns = (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
    int64_t raw = (int64_t)((ns >> 15) & 127ULL) - 64;
    pool[i] = raw * q[i & 63];
    s = ns;
  }
}

static int64_t idct_cell(const int64_t *pool, const int64_t *cos_tbl, int base, int x, int y) {
  int cy = y * 8;
  int cx = x * 8;
  int64_t sum = 0;
  for (int v = 0; v < 8; v++) {
    int rbase = v * 8;
    int64_t rs = 0;
    for (int u = 0; u < 8; u++) {
      int64_t c = pool[(base + rbase + u) & 255];
      rs += c * cos_tbl[cx + u];
    }
    int64_t rval = (rs + 512) >> 10;
    sum += rval * cos_tbl[cy + v];
  }
  int64_t px = ((sum + 4096) >> 13) + 128;
  return (px < 0) ? 0 : ((px > 255) ? 255 : px);
}

int main(void) {
  static const int64_t q[64] = {
      16, 11, 10, 16, 24,  40,  51,  61,  12, 12, 14, 19, 26,  58,  60,  55,
      14, 13, 16, 24, 40,  57,  69,  56,  14, 17, 22, 29, 51,  87,  80,  62,
      18, 22, 37, 56, 68,  109, 103, 77,  24, 35, 55, 64, 81,  104, 113, 92,
      49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99};
  static const int64_t cos_tbl[64] = {
      1024, 1004, 946,  851,   724,  569,   392,  200,  1024, 851,   392,  -200,  -724,
      -1004, -946, -569, 1024, 569,  -392,  -1004, -724, 200,  946,   851,  1024,  200,
      -946, -569, 724,  851,   -392, -1004, 1024, -200, -946, 569,   724,  -851,  -392,
      1004, 1024, -569, -392,  1004, -724,  -200, 946,  -851, 1024,  -851, 392,   200,
      -724, 1004, -946, 569,   1024, -1004, 946,  -851, 724,  -569,  392,  -200};
  int64_t pool[256];
  build_coef_pool(q, pool);
  int64_t blocks = g_blocks;
  uint64_t acc = 0;
  for (int64_t b = 0; b < blocks; b++) {
    int base = (int)((b * 37) & 255);
    int64_t cs = 0;
    for (int y = 0; y < 8; y++) {
      for (int x = 0; x < 8; x++) {
        cs = cs * 131 + idct_cell(pool, cos_tbl, base, x, y);
      }
    }
    acc = (acc * 31ULL + (uint64_t)cs) ^ ((uint64_t)cs >> 5);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
