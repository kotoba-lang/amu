#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_blocks = 12000;

static uint64_t mask32(uint64_t n) {
  return n & 4294967295ULL;
}

static uint64_t ror32(uint64_t x, unsigned int n) {
  return mask32((x >> n) | (x << (32U - n)));
}

static uint64_t big0(uint64_t x) {
  return ror32(x, 2) ^ ror32(x, 13) ^ ror32(x, 22);
}

static uint64_t big1(uint64_t x) {
  return ror32(x, 6) ^ ror32(x, 11) ^ ror32(x, 25);
}

static const uint64_t SHA256_K[64] = {
  1116352408ULL, 1899447441ULL, 3049323471ULL, 3921009573ULL,
  961987163ULL,  1508970993ULL, 2453635748ULL, 2870763221ULL,
  3624381080ULL, 310598401ULL,  607225278ULL,  1426881987ULL,
  1925078388ULL, 2162078206ULL, 2614888103ULL, 3248222580ULL,
  3835390401ULL, 4022224774ULL, 264347078ULL,  604807628ULL,
  770255983ULL,  1249150122ULL, 1555081692ULL, 1996064986ULL,
  2554220882ULL, 2821834349ULL, 2952996808ULL, 3210313671ULL,
  3336571891ULL, 3584528711ULL, 113926993ULL,  338241895ULL,
  666307205ULL,  773529912ULL,  1294757372ULL, 1396182291ULL,
  1695183700ULL, 1986661051ULL, 2177026350ULL, 2456956037ULL,
  2730485921ULL, 2820302411ULL, 3259730800ULL, 3345764771ULL,
  3516065817ULL, 3600352804ULL, 4094571909ULL, 275423344ULL,
  430227734ULL,  506948616ULL,  659060556ULL,  883997877ULL,
  958139571ULL,  1322822218ULL, 1537002063ULL, 1747873779ULL,
  1955562222ULL, 2024104815ULL, 2227730452ULL, 2361852424ULL,
  2428436474ULL, 2756734187ULL, 3204031479ULL, 3329325298ULL
};

int main(void) {
  int64_t blocks = g_blocks;
  uint64_t h0 = 1779033703ULL, h1 = 3144134277ULL, h2 = 1013904242ULL, h3 = 2773480762ULL;
  uint64_t h4 = 1359893119ULL, h5 = 2600822924ULL, h6 = 528734635ULL,  h7 = 1541459225ULL;
  for (int64_t blk = 0; blk < blocks; blk++) {
    uint64_t w = mask32(h0 ^ ((uint64_t)blk * 2654435761ULL));
    uint64_t a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
    for (int i = 0; i < 64; i++) {
      uint64_t ch = (e & f) ^ ((~e) & g);
      uint64_t maj = (a & b) ^ (a & c) ^ (b & c);
      uint64_t t1 = mask32((hh + big1(e)) + (ch + (SHA256_K[i] + w)));
      uint64_t t2 = mask32(big0(a) + maj);
      uint64_t next_w = mask32((ror32(w, 7) ^ ror32(w, 18)) + (w + 1640531527ULL));
      hh = g;
      g = f;
      f = e;
      e = mask32(d + t1);
      d = c;
      c = b;
      b = a;
      a = mask32(t1 + t2);
      w = next_w;
    }
    h0 = mask32(h0 + a);
    h1 = mask32(h1 + b);
    h2 = mask32(h2 + c);
    h3 = mask32(h3 + d);
    h4 = mask32(h4 + e);
    h5 = mask32(h5 + f);
    h6 = mask32(h6 + g);
    h7 = mask32(h7 + hh);
  }
  uint64_t out = ((h0 ^ h2) << 32) ^ ((h1 ^ h3) ^ (h4 ^ (h5 ^ (h6 ^ h7))));
  printf("%" PRId64 "\n", (int64_t)out);
  return 0;
}
