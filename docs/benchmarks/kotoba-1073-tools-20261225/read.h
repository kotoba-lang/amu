#include <stdio.h>
#include <stdlib.h>
#include <string.h>
/* all of f, with a 0 after it */
static char *slurp(FILE *f, size_t *n) {
    size_t cap = 1 << 16; char *b = malloc(cap); *n = 0;
    for (size_t k; b && (k = fread(b + *n, 1, cap - *n - 1, f)) > 0;)
        if ((*n += k) + 1 == cap) b = realloc(b, cap *= 2);
    if (!b) { fputs("out of memory\n", stderr); exit(1); }
    b[*n] = 0; return b;
}
