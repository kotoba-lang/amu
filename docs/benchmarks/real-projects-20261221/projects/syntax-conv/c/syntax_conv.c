#include "cst.h"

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

static void append_digits(StrBuf *sb, int64_t k) {
    char buf[32];
    int n = snprintf(buf, sizeof(buf), "%lld", (long long)k);
    sb_append_n(sb, buf, (size_t)n);
}

static bool tok_eq(const char *src, const VecI64 *r, int64_t k, const char *s) {
    int64_t a = t_start(r, k), b = t_end(r, k);
    size_t len = (size_t)(b - a);
    return strlen(s) == len && memcmp(src + a, s, len) == 0;
}

static int64_t pct_index(const char *p, size_t len) {
    if (len == 0 || p[0] != '%') return 0;
    if (len == 1) return 1;
    if (len == 2 && p[1] == '&') return -1;
    int64_t v = 0;
    for (size_t i = 1; i < len; i++) {
        uint8_t c = (uint8_t)p[i];
        if (c >= '0' && c <= '9') v = v * 10 + (c - '0');
        else return 0;
    }
    return v;
}

static int64_t max_pct(const char *src, const VecI64 *r, int64_t a, int64_t b) {
    int64_t mx = 0;
    for (int64_t j = a; j < b; j++) {
        if (t_kind(r, j) == 2 && t_sub(r, j) == 3) return -2;
        if (t_kind(r, j) == 7) {
            int64_t s = t_start(r, j), e = t_end(r, j);
            int64_t ix = pct_index(src + s, (size_t)(e - s));
            if (ix == -1) return -1;
            if (ix > mx) mx = ix;
        }
    }
    return mx;
}

static int64_t discard_end(const VecI64 *r, int64_t j, int64_t b, int64_t n) {
    int64_t m = j, k = 0;
    while (true) {
        int64_t m2 = skip_layout(r, m, b);
        if (m2 < b && t_kind(r, m2) == 9) {
            m = m2 + 1;
            k++;
        } else {
            m = m2;
            break;
        }
    }
    for (int64_t left = k; left > 0; left--) {
        if (m >= b) return -1;
        m = skip_layout(r, form_end(r, m, n), b);
    }
    return m;
}

static int64_t arm_index(const char *src, const VecI64 *r, const VecI64 *ks, const char *feature) {
    size_t flen = strlen(feature);
    int64_t kc = kid_count(ks);
    for (int64_t i = 0; i < kc; i += 2) {
        int64_t a = t_start(r, kid_start(ks, i));
        int64_t b = t_end(r, kid_end(ks, i) - 1);
        if ((size_t)(b - a) == flen && memcmp(src + a, feature, flen) == 0) return i + 1;
    }
    return -1;
}

static bool ns_name(const char *src, const VecI64 *r, int64_t *out_s, int64_t *out_e) {
    int64_t n = cst_tok_count(r);
    for (int64_t j = 0; j + 1 < n; j++) {
        if (t_kind(r, j) == 2 && t_sub(r, j) == 0) {
            int64_t h = skip_layout(r, j + 1, n);
            if (h < n && t_kind(r, h) == 7 && tok_eq(src, r, h, "ns")) {
                int64_t m = skip_layout(r, h + 1, n);
                if (m < n && t_kind(r, m) == 7) {
                    *out_s = t_start(r, m);
                    *out_e = t_end(r, m);
                    return true;
                }
                return false;
            }
        }
    }
    return false;
}

static bool is_auto_kw(const char *p, size_t len, bool has_ns) {
    if (!has_ns || len <= 2 || p[0] != ':' || p[1] != ':') return false;
    return memchr(p, '/', len) == NULL;
}

static bool rw(const char *src, const VecI64 *r, int64_t a, int64_t b, int64_t n,
               bool pct, const char *ns, size_t ns_len, StrBuf *out) {
    int64_t j = a;
    while (j < b) {
        int64_t kd = t_kind(r, j);
        if (kd == 9) {
            int64_t e = discard_end(r, j, b, n);
            if (e < 0) return false;
            j = e;
        } else if (kd == 2 && t_sub(r, j) == 3) {
            int64_t e = form_end(r, j, n);
            int64_t mx = max_pct(src, r, j + 1, e - 1);
            if (mx < 0) return false;
            StrBuf inner;
            sb_init(&inner);
            if (!rw(src, r, j + 1, e - 1, n, true, ns, ns_len, &inner)) {
                sb_free(&inner);
                return false;
            }
            sb_append(out, "(fn [");
            for (int64_t i = 1; i <= mx; i++) {
                if (i > 1) sb_append(out, " ");
                sb_append(out, "p");
                append_digits(out, i);
            }
            sb_append(out, "] (");
            sb_append_n(out, inner.data, inner.len);
            sb_append(out, "))");
            sb_free(&inner);
            j = e;
        } else if (kd == 2 && t_sub(r, j) == 5) {
            int64_t e = form_end(r, j, n);
            VecI64 ks = kids(r, j, n);
            bool splice = (t_end(r, j) - t_start(r, j)) > 3;
            if (kid_count(&ks) % 2 != 0) {
                vec_i64_free(&ks);
                return false;
            }
            int64_t k1 = arm_index(src, r, &ks, ":kotoba");
            int64_t k2 = k1 < 0 ? arm_index(src, r, &ks, ":default") : k1;
            if (k2 < 0) {
                vec_i64_free(&ks);
                j = e;
            } else {
                int64_t fa = kid_start(&ks, k2), fb = kid_end(&ks, k2);
                bool is_vec = splice && t_kind(r, fa) == 2 && t_sub(r, fa) == 1;
                bool ok = rw(src, r, is_vec ? fa + 1 : fa, is_vec ? fb - 1 : fb, n, pct, ns, ns_len, out);
                vec_i64_free(&ks);
                if (!ok) return false;
                j = e;
            }
        } else if (kd == 8 && tok_eq(src, r, j, "'") && skip_layout(r, j + 1, b) < b &&
                   t_kind(r, skip_layout(r, j + 1, b)) == 7) {
            int64_t m = skip_layout(r, j + 1, b);
            sb_append(out, "(quote ");
            sb_append_n(out, src + t_start(r, m), (size_t)(t_end(r, m) - t_start(r, m)));
            sb_append(out, ")");
            j = m + 1;
        } else if (kd == 7 && pct && pct_index(src + t_start(r, j), (size_t)(t_end(r, j) - t_start(r, j))) > 0) {
            sb_append(out, "p");
            append_digits(out, pct_index(src + t_start(r, j), (size_t)(t_end(r, j) - t_start(r, j))));
            j++;
        } else if (kd == 7 && is_auto_kw(src + t_start(r, j), (size_t)(t_end(r, j) - t_start(r, j)), ns_len > 0)) {
            sb_append(out, ":");
            sb_append_n(out, ns, ns_len);
            sb_append(out, "/");
            sb_append_n(out, src + t_start(r, j) + 2, (size_t)(t_end(r, j) - t_start(r, j) - 2));
            j++;
        } else {
            sb_append_n(out, src + t_start(r, j), (size_t)(t_end(r, j) - t_start(r, j)));
            j++;
        }
    }
    return true;
}

static char *convert(const char *src) {
    size_t len = strlen(src);
    VecI64 r = cst_read(src, len);
    if (r.data[0] != 0) {
        vec_i64_free(&r);
        char *empty = (char *)calloc(1, 1);
        return empty;
    }
    int64_t ns_s = 0, ns_e = 0;
    bool has_ns = ns_name(src, &r, &ns_s, &ns_e);
    StrBuf out;
    sb_init(&out);
    int64_t n = cst_tok_count(&r);
    bool ok = rw(src, &r, 0, n, n, false, has_ns ? src + ns_s : "", has_ns ? (size_t)(ns_e - ns_s) : 0, &out);
    vec_i64_free(&r);
    if (!ok) {
        sb_free(&out);
        char *empty = (char *)calloc(1, 1);
        return empty;
    }
    return out.data;
}

static int64_t same_case(const char *src, const char *want) {
    char *got = convert(src);
    int64_t diff = strcmp(got, want) == 0 ? 0 : 1;
    free(got);
    return diff;
}

static int64_t case_anon_fn(void) {
    return same_case("(map #(+ % 1) xs)", "(map (fn [p1] (+ p1 1)) xs)")
         + same_case("(reduce #(+ %1 %2) 0 xs)", "(reduce (fn [p1 p2] (+ p1 p2)) 0 xs)")
         + same_case("(run #(f % %3))", "(run (fn [p1 p2 p3] (f p1 p3)))")
         + same_case("(thunk #(g))", "(thunk (fn [] (g)))")
         + same_case("(a #(b #?(:clj % :default %2)))", "(a (fn [p1 p2] (b p2)))");
}

static int64_t case_discard(void) {
    return same_case("(f #_(dead 1) x)", "(f x)")
         + same_case("[1 #_2 #_#_3 4 5]", "[1 5]")
         + same_case("#_ (a) (b)", "(b)");
}

static int64_t case_reader_conditional(void) {
    return same_case("(f #?(:clj 1 :default 2))", "(f 2)")
         + same_case("(f #?(:clj 1 :kotoba 3 :default 2))", "(f 3)")
         + same_case("(f #?(:clj 1 :cljs 2) x)", "(f  x)")
         + same_case("[a #?@(:default [b c]) d]", "[a b c d]")
         + same_case("(f #?@(:clj [1 2]) x)", "(f  x)")
         + same_case("(f #?(:default #(inc %)))", "(f (fn [p1] (inc p1)))");
}

static int64_t case_unchanged(void) {
    return same_case("(ns a (:require [b :as c]))\n(defn f [x] (+ x 1)) ; keep\n",
                     "(ns a (:require [b :as c]))\n(defn f [x] (+ x 1)) ; keep\n")
         + same_case("(f \"#(not % touched)\" x)", "(f \"#(not % touched)\" x)");
}

static int64_t case_quote(void) {
    return same_case("(f 'x 'a/b)", "(f (quote x) (quote a/b))")
         + same_case("(f \"'x\" '(1 2))", "(f \"'x\" '(1 2))")
         + same_case("(f #(g 'x %))", "(f (fn [p1] (g (quote x) p1)))");
}

static int64_t case_auto_keyword(void) {
    return same_case("(ns a.b)\n(f ::x {::y 1})", "(ns a.b)\n(f :a.b/x {:a.b/y 1})")
         + same_case("(ns a.b)\n(f ::al/x \"::s\")", "(ns a.b)\n(f ::al/x \"::s\")")
         + same_case("(f ::x)", "(f ::x)");
}

static int64_t case_refusals(void) {
    return same_case("(map #(apply f %&) xs)", "")
         + same_case("(map #(#(inc %) %) xs)", "")
         + same_case("(f #?(:clj 1 :default))", "")
         + same_case("(f #(g %", "")
         + same_case("", "");
}

int main(void) {
    int64_t failed = case_anon_fn() + case_discard() + case_reader_conditional()
                   + case_unchanged() + case_quote() + case_auto_keyword() + case_refusals();
    printf("%lld\n", (long long)failed);
    return 0;
}
