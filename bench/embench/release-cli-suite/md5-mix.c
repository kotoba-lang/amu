#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_blocks = 20000;

static uint64_t mask32(uint64_t x) { return x & 4294967295ULL; }

static uint64_t rol32(uint64_t x, uint64_t n) {
  return mask32((x << n) | (x >> (32ULL - n)));
}

int main(void) {
  const uint64_t kvec[64] = {
      3614090360ULL, 3905402710ULL, 606105819ULL,  3250441966ULL,
      4118548399ULL, 1200080426ULL, 2821735955ULL, 4249261313ULL,
      1770035416ULL, 2336552879ULL, 4294925233ULL, 2304563134ULL,
      1804603682ULL, 4254626195ULL, 2792965006ULL, 1236535329ULL,
      4129170786ULL, 3225465664ULL, 643717713ULL,  3921069994ULL,
      3593408605ULL, 38016083ULL,   3634488961ULL, 3889429448ULL,
      568446438ULL,  3275163606ULL, 4107603335ULL, 1163531501ULL,
      2850285829ULL, 4243563512ULL, 1735328473ULL, 2368359562ULL,
      4294588738ULL, 2272392833ULL, 1839030562ULL, 4259657740ULL,
      2763975236ULL, 1272893353ULL, 4139469664ULL, 3200236656ULL,
      681279174ULL,  3936430074ULL, 3572445317ULL, 76029189ULL,
      3654602809ULL, 3873151461ULL, 530742520ULL,  3299628645ULL,
      4096336452ULL, 1126891415ULL, 2878612391ULL, 4237533241ULL,
      1700485571ULL, 2399980690ULL, 4293915773ULL, 2240044497ULL,
      1873313359ULL, 4264355552ULL, 2734768916ULL, 1309151649ULL,
      4149444226ULL, 3174756917ULL, 718787259ULL,  3951481745ULL};
  const uint64_t svec[64] = {
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9,  14, 20, 5, 9,  14, 20, 5, 9,  14, 20, 5, 9,  14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21};

  int64_t blocks = g_blocks;
  uint64_t a = 1732584193ULL;
  uint64_t b = 4023233417ULL;
  uint64_t c = 2562383102ULL;
  uint64_t d = 271733878ULL;

  for (int64_t blk = 0; blk < blocks; blk++) {
    uint64_t m = mask32(a ^ ((uint64_t)blk * 2246822519ULL));
    uint64_t aa = a, bb = b, cc = c, dd = d;
    for (int i = 0; i < 64; i++) {
      uint64_t f;
      if (i < 16) {
        f = (bb & cc) | (mask32(~bb) & dd);
      } else if (i < 32) {
        f = (dd & bb) | (mask32(~dd) & cc);
      } else if (i < 48) {
        f = bb ^ cc ^ dd;
      } else {
        f = cc ^ (bb | mask32(~dd));
      }
      uint64_t tmp = mask32(aa + f + kvec[i] + m);
      uint64_t nb = mask32(bb + rol32(tmp, svec[i]));
      aa = dd;
      dd = cc;
      cc = bb;
      bb = nb;
      m = mask32(m * 1664525ULL + 1013904223ULL);
    }
    a = mask32(a + aa);
    b = mask32(b + bb);
    c = mask32(c + cc);
    d = mask32(d + dd);
  }
  uint64_t out = ((a ^ c) << 32) ^ (b ^ d);
  printf("%" PRId64 "\n", (int64_t)out);
  return 0;
}
