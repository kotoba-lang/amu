#include "read.h"
#include <ctype.h>
/* the end of the field that begins at p, in the line that ends at e */
static char *field_end(char *p, char *e) {
    int quoted = 0;
    for (; p < e && (quoted || *p != ','); p++) if (*p == '"') quoted = !quoted;
    return p;
}
/* field k of the line p..e, without its quotes, in out */
static void field(char *p, char *e, int k, char **out, size_t *cap) {
    char *end = field_end(p, e);
    while (k-- > 0) { if (end >= e) { **out = 0; return; } p = end + 1; end = field_end(p, e); }
    while (p < end && isspace((unsigned char)*p)) p++;
    while (end > p && isspace((unsigned char)end[-1])) end--;
    if ((size_t)(end - p) + 1 > *cap && !(*out = realloc(*out, *cap = 2 * (end - p) + 1))) exit(1);
    char *o = *out; int quoted = end - p > 1 && *p == '"';
    if (quoted) { p++; end--; }
    while (p < end) { if (quoted && *p == '"' && p + 1 < end && p[1] == '"') p++; *o++ = *p++; }
    *o = 0;
}
/* "12.5" as 12500000 millionths; 0 when it is not a number */
static int millionths(const char *s, long long *value) {
    int neg = *s == '-', places = -1; long long n = 0;
    for (s += neg; *s; s++) {
        if (*s == '.' && places < 0) { places = 0; continue; }
        if (!isdigit((unsigned char)*s) || places == 6) return 0;
        if (__builtin_mul_overflow(n, 10LL, &n) || __builtin_add_overflow(n, (long long)(*s - '0'), &n)) return 0;
        if (places >= 0) places++;
    }
    for (places = places < 0 ? 0 : places; places < 6; places++) if (__builtin_mul_overflow(n, 10LL, &n)) return 0;
    *value = neg ? -n : n; return 1;
}
int main(int argc, char **argv) {
    if (argc < 2) { fputs("usage: csvsum COLUMN [FILE]\n", stderr); return 2; }
    FILE *f = argc > 2 ? fopen(argv[2], "rb") : stdin; if (!f) { perror(argv[2]); return 1; }
    size_t size, cap = 256; char *b = slurp(f, &size), *stop = b + size, *text = malloc(cap); int column = -1; long long sum = 0, value;
    for (long line = 1; b <= stop; line++) {
        char *e = memchr(b, '\n', stop - b); if (!e) e = stop;
        if (line == 1) {
            int columns = 1; for (char *p = field_end(b, e); p < e; p = field_end(p + 1, e)) columns++;
            for (int k = columns - 1; k >= 0; k--) { field(b, e, k, &text, &cap); if (!strcmp(text, argv[1])) column = k; }
            if (column < 0) { fprintf(stderr, "csvsum: there is no column %s\n", argv[1]); return 1; }
        } else {
            char *p = b; while (p < e && isspace((unsigned char)*p)) p++;
            if (p < e) {
                field(b, e, column, &text, &cap);
                if (!millionths(text, &value)) { fprintf(stderr, "csvsum: line %ld: \"%s\" is not a number\n", line, text); return 1; }
                if (__builtin_add_overflow(sum, value, &sum)) { fputs("csvsum: the sum is too large\n", stderr); return 1; }
            }
        }
        b = e + 1;
    }
    unsigned long long n = sum < 0 ? -(unsigned long long)sum : sum; char d[8]; snprintf(d, sizeof d, "%06llu", n % 1000000);
    int end = 6; while (end && d[end - 1] == '0') end--;
    d[end] = 0; printf("%s%llu%s%s\n", sum < 0 ? "-" : "", n / 1000000, end ? "." : "", d); return 0;
}
