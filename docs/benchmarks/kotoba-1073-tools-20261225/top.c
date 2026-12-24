#include "read.h"
typedef struct { char *word; size_t size; long count; } entry;
static int cmp(const void *a, const void *b) {
    const entry *x = a, *y = b; if (x->count != y->count) return x->count < y->count ? 1 : -1;
    size_t n = x->size < y->size ? x->size : y->size; int c = memcmp(x->word, y->word, n);
    return c ? c : (x->size > y->size) - (x->size < y->size);
}
int main(int argc, char **argv) {
    long top = argc > 1 ? atol(argv[1]) : 10; FILE *f = argc > 2 ? fopen(argv[2], "rb") : stdin; if (!f) { perror(argv[2]); return 1; }
    size_t size, cap = 1024, used = 0; char *b = slurp(f, &size); entry *t = calloc(cap, sizeof *t);
    for (size_t i = 0, start = 0; i <= size; i++) {
        unsigned char c = i < size ? b[i] : 32; if (c >= 'A' && c <= 'Z') c = b[i] = c + 32;
        if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '\'' || c >= 128) continue;
        if (i > start) {
            size_t n = i - start; unsigned long long h = 1469598103934665603ULL; for (size_t k = start; k < i; k++) h = (h ^ (unsigned char)b[k]) * 1099511628211ULL;
            size_t at = h & (cap - 1); while (t[at].word && (t[at].size != n || memcmp(t[at].word, b + start, n))) at = (at + 1) & (cap - 1);
            if (!t[at].word) { t[at].word = b + start; t[at].size = n; used++; }
            t[at].count++;
            if (used * 2 > cap) {
                entry *old = t; size_t m = cap; t = calloc(cap *= 2, sizeof *t); if (!t) return 1;
                for (size_t k = 0; k < m; k++) if (old[k].word) {
                    h = 1469598103934665603ULL; for (size_t j = 0; j < old[k].size; j++) h = (h ^ (unsigned char)old[k].word[j]) * 1099511628211ULL;
                    at = h & (cap - 1); while (t[at].word) at = (at + 1) & (cap - 1); t[at] = old[k];
                }
                free(old);
            }
        }
        start = i + 1;
    }
    size_t n = 0; for (size_t k = 0; k < cap; k++) if (t[k].word) t[n++] = t[k];
    qsort(t, n, sizeof *t, cmp);
    for (size_t k = 0; k < n && (long)k < top; k++) printf("%ld %.*s\n", t[k].count, (int)t[k].size, t[k].word);
    return 0;
}
