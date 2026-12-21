#include "posix_path.h"

#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

typedef struct { size_t s, e; } Seg;
typedef struct { Seg *data; size_t len, cap; } SegVec;

static void seg_push(SegVec *v, size_t s, size_t e) {
    if (v->len == v->cap) {
        size_t nc = v->cap == 0 ? 8 : v->cap * 2;
        Seg *nd = (Seg *)realloc(v->data, nc * sizeof(Seg));
        if (!nd) abort();
        v->data = nd;
        v->cap = nc;
    }
    v->data[v->len].s = s;
    v->data[v->len].e = e;
    v->len++;
}

static char *dup_slice(const char *p, size_t s, size_t e) {
    size_t n = e - s;
    char *out = (char *)malloc(n + 1);
    if (!out) abort();
    memcpy(out, p + s, n);
    out[n] = '\0';
    return out;
}

static SegVec segments(const char *p) {
    SegVec v = {NULL, 0, 0};
    size_t n = strlen(p), i = 0;
    while (i < n) {
        const char *sl = (const char *)memchr(p + i, '/', n - i);
        if (!sl) {
            seg_push(&v, i, n);
            break;
        }
        size_t j = (size_t)(sl - p);
        if (j > i) seg_push(&v, i, j);
        i = j + 1;
    }
    return v;
}

static bool is_dot(const char *p, Seg s) {
    return (s.e - s.s) == 1 && p[s.s] == '.';
}

static bool is_dotdot(const char *p, Seg s) {
    return (s.e - s.s) == 2 && p[s.s] == '.' && p[s.s + 1] == '.';
}

char *pp_basename(const char *p) {
    SegVec segs = segments(p);
    char *out = segs.len == 0 ? dup_slice("", 0, 0) : dup_slice(p, segs.data[segs.len - 1].s, segs.data[segs.len - 1].e);
    free(segs.data);
    return out;
}

char *pp_dirname(const char *p) {
    size_t n = strlen(p);
    if (n == 0) return dup_slice(".", 0, 1);
    bool root = p[0] == '/';
    SegVec segs = segments(p);
    long end = segs.len == 0 ? -1 : (long)segs.data[segs.len - 1].s - 1;
    free(segs.data);
    if (end < 1) return root ? dup_slice("/", 0, 1) : dup_slice(".", 0, 1);
    if (root && end == 1) return dup_slice("//", 0, 2);
    return dup_slice(p, 0, (size_t)end);
}

char *pp_normalize(const char *p) {
    size_t n = strlen(p);
    if (n == 0) return dup_slice(".", 0, 1);
    bool abs = p[0] == '/';
    SegVec segs = segments(p);
    bool trailing = segs.len == 0 || segs.data[segs.len - 1].e < n;
    SegVec st = {NULL, 0, 0};
    for (size_t i = 0; i < segs.len; i++) {
        Seg s = segs.data[i];
        if (is_dot(p, s)) continue;
        if (is_dotdot(p, s)) {
            if (st.len > 0 && !is_dotdot(p, st.data[st.len - 1])) st.len--;
            else if (!abs) seg_push(&st, s.s, s.e);
        } else {
            seg_push(&st, s.s, s.e);
        }
    }
    free(segs.data);
    size_t cap = n + 4;
    char *out = (char *)malloc(cap);
    if (!out) abort();
    size_t pos = 0;
    if (st.len == 0) {
        free(st.data);
        if (abs) { out[0] = '/'; out[1] = '\0'; return out; }
        if (trailing) { out[0] = '.'; out[1] = '/'; out[2] = '\0'; return out; }
        out[0] = '.'; out[1] = '\0'; return out;
    }
    if (abs) out[pos++] = '/';
    for (size_t i = 0; i < st.len; i++) {
        if (i > 0) out[pos++] = '/';
        size_t slen = st.data[i].e - st.data[i].s;
        memcpy(out + pos, p + st.data[i].s, slen);
        pos += slen;
    }
    if (trailing) out[pos++] = '/';
    out[pos] = '\0';
    free(st.data);
    return out;
}

char *pp_join(const char *a, const char *b) {
    size_t la = strlen(a), lb = strlen(b);
    if (la == 0 && lb == 0) return dup_slice(".", 0, 1);
    if (la == 0) return pp_normalize(b);
    if (lb == 0) return pp_normalize(a);
    char *tmp = (char *)malloc(la + lb + 2);
    if (!tmp) abort();
    memcpy(tmp, a, la);
    tmp[la] = '/';
    memcpy(tmp + la + 1, b, lb);
    tmp[la + lb + 1] = '\0';
    char *out = pp_normalize(tmp);
    free(tmp);
    return out;
}
