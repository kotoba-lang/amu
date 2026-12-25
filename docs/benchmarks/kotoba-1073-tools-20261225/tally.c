#include "read.h"
static void show(const long n[3], char option, const char *name) {
    if (option) printf("%ld%s\n", n[option == 'l' ? 0 : option == 'w' ? 1 : 2], name);
    else printf("%ld %ld %ld%s\n", n[0], n[1], n[2], name);
}
static void measure(FILE *f, long n[3]) {
    size_t size; char *b = slurp(f, &size); int inside = 0; n[0] = n[1] = 0; n[2] = size;
    for (size_t i = 0; i < size; i++) {
        unsigned char c = b[i]; int space = c == 32 || (c >= 9 && c <= 13);
        n[0] += c == 10; n[1] += inside && space; inside = !space;
    }
    n[1] += inside; free(b);
}
int main(int argc, char **argv) {
    int i = 1, code = 0; char option = 0; long n[3], total[3] = {0, 0, 0};
    if (argc > 1 && (!strcmp(argv[1], "-l") || !strcmp(argv[1], "-w") || !strcmp(argv[1], "-c"))) option = argv[i++][1];
    if (i == argc) { measure(stdin, n); show(n, option, ""); return 0; }
    int many = argc - i > 1;
    for (; i < argc; i++) {
        FILE *f = fopen(argv[i], "rb");
        if (!f) { fprintf(stderr, "tally: "); perror(argv[i]); code = 1; continue; }
        measure(f, n); fclose(f);
        for (int k = 0; k < 3; k++) total[k] += n[k];
        char name[4200]; snprintf(name, sizeof name, " %s", argv[i]); show(n, option, name);
    }
    if (many) show(total, option, " total");
    return code;
}
