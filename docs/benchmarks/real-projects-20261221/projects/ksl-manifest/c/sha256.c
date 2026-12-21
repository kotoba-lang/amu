#include "sha256.h"

#include <stdint.h>
#include <string.h>

static const uint32_t K[64] = {
    1116352408u, 1899447441u, 3049323471u, 3921009573u, 961987163u, 1508970993u, 2453635748u, 2870763221u,
    3624381080u, 310598401u, 607225278u, 1426881987u, 1925078388u, 2162078206u, 2614888103u, 3248222580u,
    3835390401u, 4022224774u, 264347078u, 604807628u, 770255983u, 1249150122u, 1555081692u, 1996064986u,
    2554220882u, 2821834349u, 2952996808u, 3210313671u, 3336571891u, 3584528711u, 113926993u, 338241895u,
    666307205u, 773529912u, 1294757372u, 1396182291u, 1695183700u, 1986661051u, 2177026350u, 2456956037u,
    2730485921u, 2820302411u, 3259730800u, 3345764771u, 3516065817u, 3600352804u, 4094571909u, 275423344u,
    430227734u, 506948616u, 659060556u, 883997877u, 958139571u, 1322822218u, 1537002063u, 1747873779u,
    1955562222u, 2024104815u, 2227730452u, 2361852424u, 2428436474u, 2756734187u, 3204031479u, 3329325298u
};

static inline uint32_t rotr(uint32_t v, unsigned c) {
    return (v >> c) | (v << (32u - c));
}

static inline uint8_t msg_byte(const uint8_t *bs, size_t len, size_t idx, size_t total) {
    if (idx < len) return bs[idx];
    if (idx == len) return 128u;
    if (idx < total - 8) return 0u;
    return (uint8_t)(((uint64_t)len * 8u) >> (((total - 1) - idx) * 8));
}

void sha256_text(const char *text, char out_hex[65]) {
    static const char HEX[] = "0123456789abcdef";
    const uint8_t *bs = (const uint8_t *)text;
    size_t len = strlen(text);
    size_t total = ((len + 72) / 64) * 64;
    uint32_t H[8] = {
        1779033703u, 3144134277u, 1013904242u, 2773480762u,
        1359893119u, 2600822924u, 528734635u, 1541459225u
    };
    for (size_t start = 0; start < total; start += 64) {
        uint32_t W[64];
        for (size_t i = 0; i < 16; i++) {
            size_t p = start + i * 4;
            W[i] = ((uint32_t)msg_byte(bs, len, p, total) << 24)
                 | ((uint32_t)msg_byte(bs, len, p + 1, total) << 16)
                 | ((uint32_t)msg_byte(bs, len, p + 2, total) << 8)
                 | ((uint32_t)msg_byte(bs, len, p + 3, total));
        }
        for (size_t i = 16; i < 64; i++) {
            uint32_t s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >> 3);
            uint32_t s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >> 10);
            W[i] = W[i - 16] + s0 + W[i - 7] + s1;
        }
        uint32_t a = H[0], b = H[1], c = H[2], d = H[3];
        uint32_t e = H[4], f = H[5], g = H[6], h = H[7];
        for (size_t i = 0; i < 64; i++) {
            uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            uint32_t ch = (e & f) ^ ((~e) & g);
            uint32_t t1 = h + S1 + ch + K[i] + W[i];
            uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            uint32_t t2 = S0 + maj;
            h = g; g = f; f = e; e = d + t1;
            d = c; c = b; b = a; a = t1 + t2;
        }
        H[0] += a; H[1] += b; H[2] += c; H[3] += d;
        H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    for (int i = 0; i < 8; i++) {
        for (int j = 0; j < 8; j++) {
            out_hex[i * 8 + j] = HEX[(H[i] >> ((7 - j) * 4)) & 15u];
        }
    }
    out_hex[64] = '\0';
}
