#include "cst.h"
#include "test_conv.h"

#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} StrBuf;

static void sb_init(StrBuf *s) {
    s->data = (char *)malloc(16);
    if (!s->data) abort();
    s->data[0] = '\0';
    s->len = 0;
    s->cap = 16;
}

static void sb_append_n(StrBuf *s, const char *p, size_t n) {
    if (s->len + n + 1 > s->cap) {
        size_t ncap = s->cap * 2;
        while (ncap < s->len + n + 1) ncap *= 2;
        char *nd = (char *)realloc(s->data, ncap);
        if (!nd) abort();
        s->data = nd;
        s->cap = ncap;
    }
    memcpy(s->data + s->len, p, n);
    s->len += n;
    s->data[s->len] = '\0';
}

static void sb_append(StrBuf *s, const char *p) { sb_append_n(s, p, strlen(p)); }
static void sb_free(StrBuf *s) { free(s->data); s->data = NULL; s->len = 0; s->cap = 0; }

static inline int64_t t_kind(const VecI64 *r, int64_t k) { return r->data[2 + 4 * k]; }
static inline int64_t t_sub(const VecI64 *r, int64_t k) { return r->data[3 + 4 * k]; }
static inline int64_t t_start(const VecI64 *r, int64_t k) { return r->data[4 + 4 * k]; }
static inline int64_t t_end(const VecI64 *r, int64_t k) { return r->data[5 + 4 * k]; }

static inline bool is_layout(const VecI64 *r, int64_t k) {
    int64_t kd = t_kind(r, k);
    return kd == 0 || kd == 1;
}

static int64_t skip_layout(const VecI64 *r, int64_t k, int64_t n) {
    int64_t j = k;
    while (j < n && is_layout(r, j)) j++;
    return j;
}

static int64_t form_end(const VecI64 *r, int64_t k, int64_t n) {
    int64_t kd = t_kind(r, k);
    if (kd == 2) {
        int64_t j = k + 1, depth = 1;
        while (j < n) {
            if (t_kind(r, j) == 2) depth++;
            else if (t_kind(r, j) == 3) {
                if (depth == 1) return j + 1;
                depth--;
            }
            j++;
        }
        return n;
    } else if (kd == 8 || kd == 9) {
        int64_t m = skip_layout(r, k + 1, n);
        return m >= n ? n : form_end(r, m, n);
    } else if (kd == 10) {
        int64_t m = skip_layout(r, k + 1, n);
        if (m >= n) return n;
        int64_t e = form_end(r, m, n);
        int64_t m2 = skip_layout(r, e, n);
        return m2 >= n ? n : form_end(r, m2, n);
    }
    return k + 1;
}

static VecI64 kids(const VecI64 *r, int64_t k, int64_t n) {
    int64_t close = form_end(r, k, n) - 1;
    VecI64 out;
    vec_i64_init(&out);
    int64_t j = k + 1;
    while (true) {
        int64_t m = skip_layout(r, j, close);
        if (m >= close) break;
        int64_t e = form_end(r, m, n);
        vec_i64_push(&out, m);
        vec_i64_push(&out, e);
        j = e;
    }
    return out;
}

static inline int64_t kid_count(const VecI64 *ks) { return (int64_t)ks->len / 2; }
static inline int64_t kid_start(const VecI64 *ks, int64_t i) { return ks->data[2 * i]; }
static inline int64_t kid_end(const VecI64 *ks, int64_t i) { return ks->data[2 * i + 1]; }

static void span_slice(const VecI64 *r, int64_t a, int64_t b, int64_t *os, int64_t *oe) {
    if (a >= b) { *os = 0; *oe = 0; }
    else { *os = t_start(r, a); *oe = t_end(r, b - 1); }
}

static bool span_eq(const char *src, const VecI64 *r, int64_t a, int64_t b, const char *lit) {
    int64_t s = 0, e = 0;
    span_slice(r, a, b, &s, &e);
    size_t len = (size_t)(e - s);
    return strlen(lit) == len && memcmp(src + s, lit, len) == 0;
}

static void head_span(const VecI64 *r, int64_t k, int64_t n, int64_t *os, int64_t *oe) {
    *os = 0; *oe = 0;
    if (t_kind(r, k) == 2 && t_sub(r, k) == 0) {
        VecI64 ks = kids(r, k, n);
        if (kid_count(&ks) > 0 && t_kind(r, kid_start(&ks, 0)) == 7) {
            span_slice(r, kid_start(&ks, 0), kid_end(&ks, 0), os, oe);
        }
        vec_i64_free(&ks);
    }
}

static const char *base_name(const char *p, size_t len, size_t *out_len) {
    size_t at = 0;
    for (size_t i = 0; i < len; i++) {
        if (p[i] == '/') at = i + 1;
    }
    *out_len = len - at;
    return p + at;
}

static bool str_eq_lit(const char *p, size_t len, const char *lit) {
    return strlen(lit) == len && memcmp(p, lit, len) == 0;
}

static bool test_head(const char *p, size_t len) {
    size_t bl = 0;
    const char *b = base_name(p, len, &bl);
    return str_eq_lit(b, bl, "is") || str_eq_lit(b, bl, "testing")
        || str_eq_lit(b, bl, "are") || str_eq_lit(b, bl, "deftest");
}

static bool has_test_form(const char *src, const VecI64 *r, int64_t a, int64_t b, int64_t n) {
    for (int64_t j = a; j < b; j++) {
        if (t_kind(r, j) == 2 && t_sub(r, j) == 0) {
            int64_t hs = 0, he = 0;
            head_span(r, j, n, &hs, &he);
            if (test_head(src + hs, (size_t)(he - hs))) return true;
        }
    }
    return false;
}

static bool tform(const char *src, const VecI64 *r, int64_t a, int64_t b, int64_t n, StrBuf *out);

static bool tseq(const char *src, const VecI64 *r, const VecI64 *ks, int64_t from, int64_t n, StrBuf *out) {
    int64_t c = kid_count(ks);
    int64_t cnt = c - from;
    if (cnt <= 0) {
        sb_append(out, "true");
        return true;
    }
    StrBuf joined;
    sb_init(&joined);
    for (int64_t i = from; i < c; i++) {
        int64_t a = kid_start(ks, i), b = kid_end(ks, i);
        StrBuf piece;
        sb_init(&piece);
        if (has_test_form(src, r, a, b, n)) {
            if (!tform(src, r, a, b, n, &piece)) {
                sb_free(&piece);
                sb_free(&joined);
                return false;
            }
        } else {
            int64_t s = 0, e = 0;
            span_slice(r, a, b, &s, &e);
            sb_append(&piece, "(do ");
            sb_append_n(&piece, src + s, (size_t)(e - s));
            sb_append(&piece, " true)");
        }
        if (i > from) sb_append(&joined, " ");
        sb_append_n(&joined, piece.data, piece.len);
        sb_free(&piece);
    }
    if (cnt == 1) {
        sb_append_n(out, joined.data, joined.len);
    } else {
        sb_append(out, "(and ");
        sb_append_n(out, joined.data, joined.len);
        sb_append(out, ")");
    }
    sb_free(&joined);
    return true;
}

static bool tform(const char *src, const VecI64 *r, int64_t a, int64_t b, int64_t n, StrBuf *out) {
    (void)b;
    int64_t hs = 0, he = 0;
    head_span(r, a, n, &hs, &he);
    size_t bl = 0;
    const char *hb = base_name(src + hs, (size_t)(he - hs), &bl);
    if (str_eq_lit(hb, bl, "is")) {
        VecI64 ks = kids(r, a, n);
        if (kid_count(&ks) < 2) { vec_i64_free(&ks); return false; }
        int64_t k1s = kid_start(&ks, 1), k1e = kid_end(&ks, 1);
        int64_t xhs = 0, xhe = 0;
        if (t_kind(r, k1s) == 2) head_span(r, k1s, n, &xhs, &xhe);
        size_t xhl = 0;
        const char *xh = base_name(src + xhs, (size_t)(xhe - xhs), &xhl);
        if (str_eq_lit(xh, xhl, "thrown?") || str_eq_lit(xh, xhl, "thrown-with-msg?")) {
            vec_i64_free(&ks);
            return false;
        }
        int64_t xs = 0, xe = 0;
        span_slice(r, k1s, k1e, &xs, &xe);
        sb_append_n(out, src + xs, (size_t)(xe - xs));
        vec_i64_free(&ks);
        return true;
    } else if (str_eq_lit(hb, bl, "testing")) {
        VecI64 ks = kids(r, a, n);
        bool ok = tseq(src, r, &ks, 2, n, out);
        vec_i64_free(&ks);
        return ok;
    } else if (str_eq_lit(hb, bl, "do")) {
        VecI64 ks = kids(r, a, n);
        bool ok = tseq(src, r, &ks, 1, n, out);
        vec_i64_free(&ks);
        return ok;
    } else if (str_eq_lit(hb, bl, "let")) {
        VecI64 ks = kids(r, a, n);
        if (kid_count(&ks) < 2) { vec_i64_free(&ks); return false; }
        StrBuf body;
        sb_init(&body);
        bool ok = tseq(src, r, &ks, 2, n, &body);
        if (ok) {
            int64_t bs = 0, be = 0;
            span_slice(r, kid_start(&ks, 1), kid_end(&ks, 1), &bs, &be);
            sb_append(out, "(let ");
            sb_append_n(out, src + bs, (size_t)(be - bs));
            sb_append(out, " ");
            sb_append_n(out, body.data, body.len);
            sb_append(out, ")");
        }
        sb_free(&body);
        vec_i64_free(&ks);
        return ok;
    }
    return false;
}

static bool test_lib(const char *p, size_t len) {
    return str_eq_lit(p, len, "kotoba.test") || str_eq_lit(p, len, "clojure.test") || str_eq_lit(p, len, "cljs.test");
}

static bool list_head(const char *src, const VecI64 *r, int64_t k, int64_t n, const char *name) {
    if (!(t_kind(r, k) == 2 && t_sub(r, k) == 0)) return false;
    int64_t hs = 0, he = 0;
    head_span(r, k, n, &hs, &he);
    return str_eq_lit(src + hs, (size_t)(he - hs), name);
}

static VecI64 ns_cuts(const char *src, const VecI64 *r, const VecI64 *ks, int64_t n) {
    VecI64 cuts;
    vec_i64_init(&cuts);
    for (int64_t i = 2; i < kid_count(ks); i++) {
        int64_t ci = kid_start(ks, i);
        if (list_head(src, r, ci, n, ":require")) {
            VecI64 cs = kids(r, ci, n);
            for (int64_t j = 1; j < kid_count(&cs); j++) {
                int64_t vs = kid_start(&cs, j);
                if (t_kind(r, vs) == 2 && t_sub(r, vs) == 1) {
                    VecI64 vk = kids(r, vs, n);
                    if (kid_count(&vk) > 0) {
                        int64_t ls = 0, le = 0;
                        span_slice(r, kid_start(&vk, 0), kid_end(&vk, 0), &ls, &le);
                        if (test_lib(src + ls, (size_t)(le - ls))) {
                            vec_i64_push(&cuts, t_end(r, kid_end(&cs, j - 1) - 1));
                            vec_i64_push(&cuts, t_end(r, kid_end(&cs, j) - 1));
                        }
                    }
                    vec_i64_free(&vk);
                }
            }
            vec_i64_free(&cs);
        }
    }
    return cuts;
}

static bool ns_has_export(const char *src, const VecI64 *r, const VecI64 *ks, int64_t n) {
    for (int64_t i = 2; i < kid_count(ks); i++) {
        if (list_head(src, r, kid_start(ks, i), n, ":export")) return true;
    }
    return false;
}

static void ns_text(const char *src, const VecI64 *r, int64_t a, int64_t b, int64_t n, StrBuf *out) {
    VecI64 ks = kids(r, a, n);
    VecI64 cuts = ns_cuts(src, r, &ks, n);
    bool add = kid_count(&ks) > 1 && !ns_has_export(src, r, &ks, n);
    int64_t s0 = t_start(r, a);
    int64_t namee = kid_count(&ks) > 1 ? t_end(r, kid_end(&ks, 1) - 1) : s0;
    int64_t cur = s0;
    if (add) {
        sb_append_n(out, src + s0, (size_t)(namee - s0));
        sb_append(out, "\n  (:export [main])");
        cur = namee;
    }
    int64_t end = t_end(r, b - 1);
    for (int64_t c = 0; c < kid_count(&cuts); c++) {
        int64_t cs = cuts.data[2 * c], ce = cuts.data[2 * c + 1];
        sb_append_n(out, src + cur, (size_t)(cs - cur));
        cur = ce;
    }
    sb_append_n(out, src + cur, (size_t)(end - cur));
    vec_i64_free(&cuts);
    vec_i64_free(&ks);
}

static void append_main_def(const char *names, StrBuf *out) {
    sb_append(out, "\n(defn main [] :i64 (cond ");
    size_t len = strlen(names), start = 0;
    int64_t k = 1;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || names[i] == ' ') {
            if (k > 1) sb_append(out, " ");
            sb_append(out, "(not (");
            sb_append_n(out, names + start, i - start);
            sb_append(out, ")) ");
            char buf[32];
            int n = snprintf(buf, sizeof(buf), "%lld", (long long)k);
            sb_append_n(out, buf, (size_t)n);
            start = i + 1;
            k++;
        }
    }
    sb_append(out, " :else 42))\n");
}

char *test_conv_convert(const char *src) {
    size_t slen = strlen(src);
    VecI64 r = cst_read(src, slen);
    if (r.data[0] != 0) {
        vec_i64_free(&r);
        return (char *)calloc(1, 1);
    }
    int64_t n = cst_tok_count(&r);
    VecI64 tops;
    vec_i64_init(&tops);
    int64_t j = 0;
    while (true) {
        int64_t m = skip_layout(&r, j, n);
        if (m >= n) break;
        int64_t e = form_end(&r, m, n);
        vec_i64_push(&tops, m);
        vec_i64_push(&tops, e);
        j = e;
    }
    StrBuf out, names;
    sb_init(&out);
    sb_init(&names);
    int64_t last = 0, count = 0;
    bool has_main = false;
    bool ok = true;
    for (int64_t i = 0; i < kid_count(&tops); i++) {
        int64_t a = kid_start(&tops, i), b = kid_end(&tops, i);
        int64_t hs = 0, he = 0;
        head_span(&r, a, n, &hs, &he);
        size_t hl = 0;
        const char *h = base_name(src + hs, (size_t)(he - hs), &hl);
        if (str_eq_lit(h, hl, "deftest")) {
            VecI64 ks = kids(&r, a, n);
            if (kid_count(&ks) < 2) { vec_i64_free(&ks); ok = false; break; }
            StrBuf body;
            sb_init(&body);
            if (!tseq(src, &r, &ks, 2, n, &body)) {
                sb_free(&body);
                vec_i64_free(&ks);
                ok = false;
                break;
            }
            int64_t ns = 0, ne = 0;
            span_slice(&r, kid_start(&ks, 1), kid_end(&ks, 1), &ns, &ne);
            sb_append_n(&out, src + last, (size_t)(t_start(&r, a) - last));
            sb_append(&out, "(defn ");
            sb_append_n(&out, src + ns, (size_t)(ne - ns));
            sb_append(&out, " [] :bool ");
            sb_append_n(&out, body.data, body.len);
            sb_append(&out, ")");
            if (count > 0) sb_append(&names, " ");
            sb_append_n(&names, src + ns, (size_t)(ne - ns));
            count++;
            last = t_end(&r, b - 1);
            sb_free(&body);
            vec_i64_free(&ks);
        } else if (str_eq_lit(h, hl, "ns")) {
            sb_append_n(&out, src + last, (size_t)(t_start(&r, a) - last));
            ns_text(src, &r, a, b, n, &out);
            last = t_end(&r, b - 1);
        } else if (str_eq_lit(h, hl, "defn")) {
            VecI64 ks = kids(&r, a, n);
            if (kid_count(&ks) > 1 && span_eq(src, &r, kid_start(&ks, 1), kid_end(&ks, 1), "main")) {
                has_main = true;
            }
            vec_i64_free(&ks);
        }
    }
    vec_i64_free(&tops);
    vec_i64_free(&r);
    if (!ok || count == 0) {
        sb_free(&out);
        sb_free(&names);
        return (char *)calloc(1, 1);
    }
    sb_append_n(&out, src + last, slen - (size_t)last);
    if (!has_main) append_main_def(names.data, &out);
    sb_free(&names);
    return out.data;
}
