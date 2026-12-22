#include "ksl_lock.h"
#include "posix_path.h"
#include "sha256.h"
#include "source_path.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int64_t hash_step(int64_t h, int64_t b) {
    return (h * 131 + b) & 2147483647LL;
}

static int64_t hash_str(int64_t h, const char *s) {
    const uint8_t *p = (const uint8_t *)s;
    size_t n = strlen(s);
    for (size_t i = 0; i < n; i++) h = hash_step(h, (int64_t)p[i]);
    return h;
}

static int64_t hash_str_owned(int64_t h, char *s) {
    h = hash_str(h, s);
    free(s);
    return h;
}

static int64_t hash_bool(int64_t h, bool v) {
    return hash_step(h, v ? 1 : 0);
}

static int64_t run_once(int64_t h) {
    const char *body_a = "(ns app.core (:export [main]))\n(defn main [] :i64 42)\n";
    const char *body_b = "(ns app.util (:export [inc1]))\n(defn inc1 [x :i64] :i64 (+ x 1))\n";
    char h_a[65], h_b[65], s0[65], s1[65], s2[65];
    sha256_text(body_a, h_a);
    sha256_text(body_b, h_b);
    char *p_a = sp_resolve_module_path("/proj/src/../src", "app.core");
    char *p_b = sp_resolve_module_path("/proj/src/.", "app.util");
    char m1[1024], m2[1024];
    snprintf(m1, sizeof(m1), "KSL1\nentry %s\nroot /proj/src\nfile %s %s\nfile %s %s\n",
             p_a, h_a, p_a, h_b, p_b);
    snprintf(m2, sizeof(m2), "KSL2\nentry %s\nmodule app.core %s\nmodule app.util %s\nfile %s %s\nfile %s %s\n",
             p_a, p_a, p_b, h_a, p_a, h_b, p_b);
    const char *bad = "KSL1\nentry /proj/../evil.kotoba\nfile 0000 /proj/a.kotoba\n";
    sha256_text("", s0);
    sha256_text("abc", s1);
    sha256_text("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", s2);
    h = hash_str(h, s0);
    h = hash_str(h, s1);
    h = hash_str(h, s2);
    h = hash_str_owned(h, pp_normalize("/a/b/../c/./d/"));
    h = hash_str_owned(h, pp_dirname("/a/b/c.kotoba"));
    h = hash_bool(h, sp_admit_source(p_a));
    h = hash_bool(h, sp_admit_source("/proj/legacy.cljk"));
    h = hash_bool(h, ksl_valid(m1));
    h = hash_bool(h, ksl_valid(m2));
    h = hash_bool(h, ksl_valid(bad));
    h = hash_bool(h, ksl_check_text(m2, p_a, body_a));
    h = hash_bool(h, ksl_check_text(m2, p_b, body_a));
    h = hash_step(h, ksl_file_count(m2));
    free(p_a);
    free(p_b);
    return h;
}

int main(void) {
    int64_t h = 29;
    for (int i = 0; i < 1000; i++) h = run_once(h);
    printf("%lld\n", (long long)h);
    return 0;
}
