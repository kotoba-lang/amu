#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_blocks = 40000;

static uint64_t gf_mul_2(uint64_t a) {
  uint64_t s = (a & 255ULL) << 1;
  return ((a & 128ULL) != 0) ? ((s ^ 27ULL) & 255ULL) : (s & 255ULL);
}

static uint64_t gf_mul(uint64_t a, uint64_t b) {
  uint64_t aa = a & 255ULL;
  uint64_t bb = b & 255ULL;
  uint64_t p = 0;
  for (int i = 0; i < 8; i++) {
    if ((bb & 1ULL) != 0) {
      p ^= aa;
    }
    aa = gf_mul_2(aa);
    bb >>= 1;
  }
  return p;
}

static uint64_t gf_inv_pow(uint64_t a) {
  if (a == 0) {
    return 0;
  }
  uint64_t e = 254;
  uint64_t cur = a;
  uint64_t acc = 1;
  while (e != 0) {
    if ((e & 1ULL) != 0) {
      acc = gf_mul(acc, cur);
    }
    e >>= 1;
    cur = gf_mul(cur, cur);
  }
  return acc;
}

static uint64_t rotl8(uint64_t x, int n) {
  return ((x << n) | (x >> (8 - n))) & 255ULL;
}

static uint64_t sbox_entry(uint64_t x) {
  uint64_t inv = gf_inv_pow(x);
  return 99ULL ^ inv ^ rotl8(inv, 1) ^ rotl8(inv, 2) ^ rotl8(inv, 3) ^ rotl8(inv, 4);
}

static inline uint64_t get_byte(uint64_t w, int idx) {
  return (w >> (idx * 8)) & 255ULL;
}

static inline uint64_t pack4(uint64_t b0, uint64_t b1, uint64_t b2, uint64_t b3) {
  return (b0 & 255ULL) | ((b1 & 255ULL) << 8) | ((b2 & 255ULL) << 16) | ((b3 & 255ULL) << 24);
}

static uint64_t sub_word(const uint64_t *sbox, uint64_t w) {
  return pack4(sbox[get_byte(w, 0)], sbox[get_byte(w, 1)], sbox[get_byte(w, 2)],
               sbox[get_byte(w, 3)]);
}

static uint64_t mix_col(uint64_t col) {
  uint64_t s0 = get_byte(col, 0);
  uint64_t s1 = get_byte(col, 1);
  uint64_t s2 = get_byte(col, 2);
  uint64_t s3 = get_byte(col, 3);
  uint64_t x0 = gf_mul_2(s0);
  uint64_t x1 = gf_mul_2(s1);
  uint64_t x2 = gf_mul_2(s2);
  uint64_t x3 = gf_mul_2(s3);
  uint64_t t = s0 ^ s1 ^ s2 ^ s3;
  return pack4(s0 ^ t ^ x0 ^ x1, s1 ^ t ^ x1 ^ x2, s2 ^ t ^ x2 ^ x3, s3 ^ t ^ x3 ^ x0);
}

static uint64_t aes_block(const uint64_t *sbox, uint64_t c0, uint64_t c1, uint64_t c2,
                          uint64_t c3, uint64_t k0, uint64_t k1, uint64_t k2, uint64_t k3) {
  uint64_t s0 = c0 ^ k0;
  uint64_t s1 = c1 ^ k1;
  uint64_t s2 = c2 ^ k2;
  uint64_t s3 = c3 ^ k3;
  uint64_t rk0 = k0, rk1 = k1, rk2 = k2, rk3 = k3;
  for (int rd = 1;; rd++) {
    uint64_t t0 = sub_word(sbox, s0);
    uint64_t t1 = sub_word(sbox, s1);
    uint64_t t2 = sub_word(sbox, s2);
    uint64_t t3 = sub_word(sbox, s3);
    uint64_t sr0 = pack4(get_byte(t0, 0), get_byte(t1, 1), get_byte(t2, 2), get_byte(t3, 3));
    uint64_t sr1 = pack4(get_byte(t1, 0), get_byte(t2, 1), get_byte(t3, 2), get_byte(t0, 3));
    uint64_t sr2 = pack4(get_byte(t2, 0), get_byte(t3, 1), get_byte(t0, 2), get_byte(t1, 3));
    uint64_t sr3 = pack4(get_byte(t3, 0), get_byte(t0, 1), get_byte(t1, 2), get_byte(t2, 3));
    uint64_t rcon = (1ULL << (rd - 1)) & 255ULL;
    uint64_t rw = sub_word(sbox, (rk3 >> 8) | ((rk3 & 255ULL) << 24));
    uint64_t nk0 = (rk0 ^ rw ^ rcon) & 4294967295ULL;
    uint64_t nk1 = nk0 ^ rk1;
    uint64_t nk2 = nk1 ^ rk2;
    uint64_t nk3 = nk2 ^ rk3;
    uint64_t m0 = (rd == 10) ? sr0 : mix_col(sr0);
    uint64_t m1 = (rd == 10) ? sr1 : mix_col(sr1);
    uint64_t m2 = (rd == 10) ? sr2 : mix_col(sr2);
    uint64_t m3 = (rd == 10) ? sr3 : mix_col(sr3);
    uint64_t n0 = m0 ^ nk0;
    uint64_t n1 = m1 ^ nk1;
    uint64_t n2 = m2 ^ nk2;
    uint64_t n3 = m3 ^ nk3;
    if (rd == 10) {
      return ((n0 << 32) ^ n1) ^ ((n2 << 16) ^ n3);
    }
    s0 = n0;
    s1 = n1;
    s2 = n2;
    s3 = n3;
    rk0 = nk0;
    rk1 = nk1;
    rk2 = nk2;
    rk3 = nk3;
  }
}

int main(void) {
  uint64_t sbox[256];
  for (uint64_t i = 0; i < 256; i++) {
    sbox[i] = sbox_entry(i);
  }
  int64_t blocks = g_blocks;
  uint64_t s0 = 84281096ULL, s1 = 16909060ULL, s2 = 117901063ULL, s3 = 202050057ULL;
  uint64_t acc = 0;
  for (int64_t b = 0; b < blocks; b++) {
    uint64_t out = aes_block(sbox, s0, s1, s2, s3, 726238597ULL, 1452477194ULL,
                             2178715791ULL, 2904954388ULL);
    uint64_t ns0 = (out ^ ((uint64_t)b * 2654435761ULL)) & 4294967295ULL;
    uint64_t ns1 = (out >> 13) & 4294967295ULL;
    s0 = ns0;
    s1 = ns1;
    s2 ^= ns0;
    s3 ^= ns1;
    acc = (acc * 31ULL + out) ^ (out >> 19);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
