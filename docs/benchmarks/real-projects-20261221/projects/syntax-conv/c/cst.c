#include "cst.h"

#include <stdbool.h>
#include <stdlib.h>

void vec_i64_init(VecI64 *v) {
    v->data = NULL;
    v->len = 0;
    v->cap = 0;
}

void vec_i64_push(VecI64 *v, int64_t x) {
    if (v->len == v->cap) {
        size_t ncap = v->cap == 0 ? 16 : v->cap * 2;
        int64_t *nd = (int64_t *)realloc(v->data, ncap * sizeof(int64_t));
        if (!nd) abort();
        v->data = nd;
        v->cap = ncap;
    }
    v->data[v->len++] = x;
}

void vec_i64_free(VecI64 *v) {
    free(v->data);
    v->data = NULL;
    v->len = 0;
    v->cap = 0;
}

static inline bool is_ws(uint8_t b) {
    return b == 32 || b == 9 || b == 10 || b == 13 || b == 12 || b == 44;
}

static inline bool is_delim(uint8_t b) {
    return b == 40 || b == 41 || b == 91 || b == 93 || b == 123 || b == 125 || b == 34 || b == 59;
}

static inline bool is_atom_byte(uint8_t b) {
    return !(is_ws(b) || is_delim(b));
}

static inline bool is_digit(uint8_t b) {
    return b >= 48 && b <= 57;
}

static size_t atom_end(const uint8_t *bs, size_t i, size_t n) {
    size_t j = i;
    while (j < n && is_atom_byte(bs[j])) j++;
    return j;
}

static void push_tok(VecI64 *v, int64_t kind, int64_t sub, size_t s, size_t e) {
    vec_i64_push(v, kind);
    vec_i64_push(v, sub);
    vec_i64_push(v, (int64_t)s);
    vec_i64_push(v, (int64_t)e);
}

static int64_t string_end(const uint8_t *bs, size_t i, size_t n) {
    size_t j = i;
    while (j < n) {
        uint8_t b = bs[j];
        if (b == 92) j += 2;
        else if (b == 34) return (int64_t)(j + 1);
        else j++;
    }
    return -1;
}

static size_t line_end(const uint8_t *bs, size_t i, size_t n) {
    size_t j = i;
    while (j < n && bs[j] != 10) j++;
    return j;
}

static size_t ws_end(const uint8_t *bs, size_t i, size_t n) {
    size_t j = i;
    while (j < n && is_ws(bs[j])) j++;
    return j;
}

static size_t char_end(const uint8_t *bs, size_t i, size_t n) {
    if (i + 1 >= n) return n;
    uint8_t first = bs[i + 1];
    size_t k = first < 192 ? 1 : (first < 224 ? 2 : (first < 240 ? 3 : 4));
    size_t after = i + 1 + k;
    if (after > n) after = n;
    return atom_end(bs, after, n);
}

static int64_t atom_sub(const uint8_t *bs, size_t s, size_t e) {
    uint8_t b = bs[s];
    if (b == 58) return 1;
    if (is_digit(b)) return 2;
    if ((b == 43 || b == 45) && s + 1 < e && is_digit(bs[s + 1])) return 2;
    return 0;
}

static int64_t close_kind(uint8_t b) {
    return b == 41 ? 0 : (b == 93 ? 1 : 2);
}

static void st_init(VecI64 *st) {
    vec_i64_init(st);
    vec_i64_push(st, 0);
}

static inline int64_t st_depth(const VecI64 *st) { return st->data[0]; }
static inline int64_t st_top(const VecI64 *st) { return st->data[st_depth(st)]; }
static inline void st_set_top(VecI64 *st, int64_t x) { st->data[st_depth(st)] = x; }
static inline void st_pop(VecI64 *st) { st->data[0]--; }

static void st_complete(VecI64 *st) {
    while (st_depth(st) != 0) {
        int64_t t = st_top(st);
        if (t < 0) return;
        if (t > 1) {
            st_set_top(st, t - 1);
            return;
        }
        st_pop(st);
    }
}

static void st_push(VecI64 *st, int64_t x) {
    int64_t d = st_depth(st) + 1;
    st->data[0] = d;
    if ((size_t)d < st->len) st->data[d] = x;
    else vec_i64_push(st, x);
}

static VecI64 fail_result(int64_t code, size_t pos) {
    VecI64 out;
    vec_i64_init(&out);
    vec_i64_push(&out, code);
    vec_i64_push(&out, (int64_t)pos);
    return out;
}

VecI64 cst_read(const char *src, size_t n) {
    const uint8_t *bs = (const uint8_t *)src;
    VecI64 toks, st;
    vec_i64_init(&toks);
    st_init(&st);
    size_t i = 0;
    while (i < n) {
        uint8_t b = bs[i];
        if (is_ws(b)) {
            size_t e = ws_end(bs, i, n);
            push_tok(&toks, 0, 0, i, e);
            i = e;
        } else if (b == 59) {
            size_t e = line_end(bs, i, n);
            push_tok(&toks, 1, 0, i, e);
            i = e;
        } else if (b == 40 || b == 91 || b == 123) {
            int64_t sub = b == 40 ? 0 : (b == 91 ? 1 : 2);
            uint8_t cl = b == 40 ? 41 : (b == 91 ? 93 : 125);
            push_tok(&toks, 2, sub, i, i + 1);
            st_push(&st, -(2 + close_kind(cl)));
            i++;
        } else if (b == 41 || b == 93 || b == 125) {
            if (st_depth(&st) == 0 || st_top(&st) >= 0) {
                int64_t code = st_depth(&st) == 0 ? 3 : 5;
                vec_i64_free(&toks);
                vec_i64_free(&st);
                return fail_result(code, i);
            }
            if (-(2 + close_kind(b)) == st_top(&st)) {
                push_tok(&toks, 3, 0, i, i + 1);
                st_pop(&st);
                st_complete(&st);
                i++;
            } else {
                vec_i64_free(&toks);
                vec_i64_free(&st);
                return fail_result(3, i);
            }
        } else if (b == 34) {
            int64_t e = string_end(bs, i + 1, n);
            if (e < 0) {
                vec_i64_free(&toks);
                vec_i64_free(&st);
                return fail_result(1, i);
            }
            push_tok(&toks, 4, 0, i, (size_t)e);
            st_complete(&st);
            i = (size_t)e;
        } else if (b == 92) {
            size_t e = char_end(bs, i, n);
            push_tok(&toks, 6, 0, i, e);
            st_complete(&st);
            i = e;
        } else if (b == 39 || b == 96 || b == 64) {
            push_tok(&toks, 8, 0, i, i + 1);
            st_push(&st, 1);
            i++;
        } else if (b == 126) {
            size_t e = (i + 1 < n && bs[i + 1] == 64) ? i + 2 : i + 1;
            push_tok(&toks, 8, 0, i, e);
            st_push(&st, 1);
            i = e;
        } else if (b == 94) {
            push_tok(&toks, 10, 0, i, i + 1);
            st_push(&st, 2);
            i++;
        } else if (b == 35) {
            if (i + 1 >= n) {
                vec_i64_free(&toks);
                vec_i64_free(&st);
                return fail_result(6, i);
            }
            uint8_t c = bs[i + 1];
            if (c == 95) {
                push_tok(&toks, 9, 0, i, i + 2);
                st_push(&st, 1);
                i += 2;
            } else if (c == 40) {
                push_tok(&toks, 2, 3, i, i + 2);
                st_push(&st, -2);
                i += 2;
            } else if (c == 123) {
                push_tok(&toks, 2, 4, i, i + 2);
                st_push(&st, -4);
                i += 2;
            } else if (c == 39) {
                push_tok(&toks, 8, 0, i, i + 2);
                st_push(&st, 1);
                i += 2;
            } else if (c == 33) {
                size_t e = line_end(bs, i, n);
                push_tok(&toks, 1, 0, i, e);
                i = e;
            } else if (c == 34) {
                int64_t e = string_end(bs, i + 2, n);
                if (e < 0) {
                    vec_i64_free(&toks);
                    vec_i64_free(&st);
                    return fail_result(2, i);
                }
                push_tok(&toks, 5, 0, i, (size_t)e);
                st_complete(&st);
                i = (size_t)e;
            } else if (c == 63) {
                size_t p = (i + 2 < n && bs[i + 2] == 64) ? i + 3 : i + 2;
                if (p < n && bs[p] == 40) {
                    push_tok(&toks, 2, 5, i, p + 1);
                    st_push(&st, -2);
                    i = p + 1;
                } else {
                    vec_i64_free(&toks);
                    vec_i64_free(&st);
                    return fail_result(6, i);
                }
            } else if (c == 35) {
                size_t e = atom_end(bs, i + 2, n);
                push_tok(&toks, 7, 0, i, e);
                st_complete(&st);
                i = e;
            } else {
                size_t e = atom_end(bs, i + 1, n);
                if (e == i + 1) {
                    vec_i64_free(&toks);
                    vec_i64_free(&st);
                    return fail_result(6, i);
                }
                push_tok(&toks, 8, 0, i, e);
                st_push(&st, 1);
                i = e;
            }
        } else {
            size_t e = atom_end(bs, i, n);
            push_tok(&toks, 7, atom_sub(bs, i, e), i, e);
            st_complete(&st);
            i = e;
        }
    }
    if (st_depth(&st) != 0) {
        int64_t code = st_top(&st) < 0 ? 4 : 5;
        vec_i64_free(&toks);
        vec_i64_free(&st);
        return fail_result(code, n);
    }
    VecI64 out = fail_result(0, n);
    for (size_t k = 0; k < toks.len; k++) vec_i64_push(&out, toks.data[k]);
    vec_i64_free(&toks);
    vec_i64_free(&st);
    return out;
}

int64_t cst_tok_count(const VecI64 *r) {
    return ((int64_t)r->len - 2) / 4;
}
