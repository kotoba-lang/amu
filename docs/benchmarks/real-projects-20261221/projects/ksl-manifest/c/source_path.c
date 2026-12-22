#include "posix_path.h"
#include "source_path.h"

#include <stdlib.h>
#include <string.h>

static bool has_suffix(const char *s, const char *suf) {
    size_t n = strlen(s), m = strlen(suf);
    return n >= m && memcmp(s + n - m, suf, m) == 0;
}

bool sp_retired_source(const char *path) {
    return has_suffix(path, ".cljk") || has_suffix(path, ".cljc")
        || has_suffix(path, ".cljs") || has_suffix(path, ".clj");
}

bool sp_admit_source(const char *path) {
    if (!has_suffix(path, ".kotoba") || sp_retired_source(path)) return false;
    char *base = pp_basename(path);
    bool ok = strlen(base) > 7;
    free(base);
    return ok;
}

char *sp_resolve_module_path(const char *root, const char *mod_name) {
    size_t n = strlen(mod_name);
    char *rel = (char *)malloc(n + 8);
    if (!rel) abort();
    for (size_t i = 0; i < n; i++) {
        char c = mod_name[i];
        rel[i] = (c == '.') ? '/' : ((c == '-') ? '_' : c);
    }
    memcpy(rel + n, ".kotoba", 8);
    char *out = pp_join(root, rel);
    free(rel);
    return out;
}
