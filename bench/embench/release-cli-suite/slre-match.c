#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>

static volatile int64_t g_packets = 2000;

static int is_digit_ch(int64_t ch) { return ch >= 48 && ch <= 57; }

static int is_alpha_ch(int64_t ch) {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch == 95;
}

static int is_hex_ch(int64_t ch) {
  return is_digit_ch(ch) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
}

static void make_packet(int64_t seed, int64_t *buf) {
  uint64_t s = (uint64_t)seed;
  for (int i = 0; i < 192; i++) {
    uint64_t ns = (s * 1103515245ULL + 12345ULL) & 2147483647ULL;
    int64_t sel = (int64_t)((ns >> 16) & 31ULL);
    int64_t ch;
    if (sel < 10) ch = 48 + sel;
    else if (sel < 18) ch = 65 + (sel - 10);
    else if (sel < 24) ch = 97 + (sel - 18);
    else if (sel == 24) ch = 61;
    else if (sel == 25) ch = 120;
    else if (sel == 26) ch = 95;
    else if (sel == 27) ch = 32;
    else if (sel == 28) ch = 59;
    else ch = 48 + (sel & 7);
    buf[i] = ch;
    s = ns;
  }
}

static int64_t step_state(int64_t st, int64_t ch) {
  if (st == 0) return is_alpha_ch(ch) ? 1 : 0;
  if (st == 1) return (ch == 61) ? 2 : ((is_alpha_ch(ch) || is_digit_ch(ch)) ? 1 : 0);
  if (st == 2) return (ch == 48) ? 3 : (is_digit_ch(ch) ? 4 : (is_alpha_ch(ch) ? 1 : 0));
  if (st == 3) return (ch == 120 || ch == 88) ? 5 : (is_digit_ch(ch) ? 4 : (is_alpha_ch(ch) ? 1 : 0));
  if (st == 4) return is_digit_ch(ch) ? 4 : ((ch == 32 || ch == 59) ? 6 : (is_alpha_ch(ch) ? 1 : 0));
  if (st == 5) return is_hex_ch(ch) ? 7 : (is_alpha_ch(ch) ? 1 : 0);
  if (st == 7) return is_hex_ch(ch) ? 7 : ((ch == 32 || ch == 59) ? 6 : (is_alpha_ch(ch) ? 1 : 0));
  return is_alpha_ch(ch) ? 1 : 0;
}

static int64_t scan_packet(const int64_t *buf) {
  int64_t st = 0, matches = 0, span = 0;
  uint64_t acc = 0;
  for (int64_t i = 0; i < 192; i++) {
    int64_t ch = buf[i];
    int64_t nst = step_state(st, ch);
    if (nst == 6) {
      st = 0;
      matches++;
      acc = acc * 17ULL + (uint64_t)(i + span);
      span = 0;
    } else {
      st = nst;
      span = (nst > 0) ? (span + 1) : 0;
      acc = (acc + (uint64_t)(nst * ch)) ^ (acc >> 11);
    }
  }
  return (int64_t)((uint64_t)matches * 1000003ULL + (acc ^ (uint64_t)(span * 31)));
}

int main(void) {
  int64_t packets = g_packets;
  uint64_t acc = 0;
  int64_t buf[192];
  for (int64_t p = 0; p < packets; p++) {
    make_packet(503 + p * 7919, buf);
    int64_t res = scan_packet(buf);
    acc = (acc * 31ULL + (uint64_t)res) ^ ((uint64_t)res >> 9);
  }
  printf("%" PRId64 "\n", (int64_t)acc);
  return 0;
}
