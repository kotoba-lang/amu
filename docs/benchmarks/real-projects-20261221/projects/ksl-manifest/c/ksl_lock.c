#include "ksl_lock.h"
#include "sha256.h"

#include <stdlib.h>
#include <string.h>

static size_t line_end(const char *t, size_t len, size_t start) {
    size_t i = start;
    while (i < len && t[i] != '\n') i++;
    return i;
}

static bool has_prefix(const char *t, size_t start, size_t end, const char *p) {
    size_t plen = strlen(p);
    return (end - start) >= plen && memcmp(t + start, p, plen) == 0;
}

static bool is_hex64(const char *t, size_t start) {
    for (size_t i = 0; i < 64; i++) {
        char c = t[start + i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

static bool part_ok(const char *p, size_t len) {
    return !(len == 1 && p[0] == '.') && !(len == 2 && p[0] == '.' && p[1] == '.');
}

static bool ksl_path_v1(const char *p, size_t len) {
    if (len == 0 || len > 4096 || p[0] != '/') return false;
    if (len != 1 && p[len - 1] == '/') return false;
    size_t seg = 1;
    for (size_t i = 1; i <= len; i++) {
        if (i == len) return part_ok(p + seg, i - seg);
        if (p[i] == '/') {
            if (i <= seg || !part_ok(p + seg, i - seg)) return false;
            seg = i + 1;
        } else if ((uint8_t)p[i] < 32 || (uint8_t)p[i] > 126) {
            return false;
        }
    }
    return true;
}

static bool ksl_source_path(const char *p, size_t len) {
    return ksl_path_v1(p, len) && len >= 8 && memcmp(p + len - 7, ".kotoba", 7) == 0;
}

static bool ksl_path_v2(const char *p, size_t len) {
    if (len == 0 || len > 4096 || p[0] != '/') return false;
    size_t seg = 1;
    for (size_t i = 1; i <= len; i++) {
        if (i == len) return len == 1 || (i > seg && part_ok(p + seg, i - seg));
        if (p[i] == '/') {
            if (i <= seg || !part_ok(p + seg, i - seg)) return false;
            seg = i + 1;
        } else if ((uint8_t)p[i] < 32 || (uint8_t)p[i] == 127) {
            return false;
        }
    }
    return true;
}

static int span_cmp(const char *a, size_t alen, const char *b, size_t blen) {
    size_t m = alen < blen ? alen : blen;
    int c = memcmp(a, b, m);
    if (c != 0) return c;
    return alen < blen ? -1 : (alen > blen ? 1 : 0);
}

static bool root_seen(const char *t, size_t len, size_t start, size_t stop, const char *p, size_t plen) {
    size_t i = start;
    while (i < stop) {
        size_t e = line_end(t, len, i);
        if (has_prefix(t, i, e, "root ") && (e - (i + 5)) == plen && memcmp(t + i + 5, p, plen) == 0) return true;
        i = e + 1;
    }
    return false;
}

static bool ksl_hash_span(const char *t, size_t len, const char *p, size_t plen, char out_hex[65]) {
    size_t ee = line_end(t, len, 5);
    size_t i = ee + 1;
    while (i < len) {
        size_t e = line_end(t, len, i);
        if (has_prefix(t, i, e, "file ") && (e - i) > 70 &&
            (e - (i + 70)) == plen && memcmp(t + i + 70, p, plen) == 0) {
            memcpy(out_hex, t + i + 5, 64);
            out_hex[64] = '\0';
            return true;
        }
        i = e + 1;
    }
    out_hex[0] = '\0';
    return false;
}

static size_t ksl_space(const char *t, size_t start, size_t end) {
    size_t i = start;
    while (i < end && t[i] != ' ') i++;
    return i;
}

static int ksl_path_mappings(const char *t, size_t len, const char *w, size_t wlen) {
    size_t ee = line_end(t, len, 5);
    size_t i = ee + 1;
    int count = 0;
    while (i < len) {
        size_t e = line_end(t, len, i);
        size_t sp = ksl_space(t, i + 7, e);
        if (has_prefix(t, i, e, "module ") && sp < e &&
            (e - (sp + 1)) == wlen && memcmp(t + sp + 1, w, wlen) == 0) {
            count++;
        }
        i = e + 1;
    }
    return count;
}

static bool ksl_mod_name(const char *t, size_t s, size_t e) {
    if (e <= s || (e - s) > 1024) return false;
    for (size_t i = s; i < e; i++) {
        uint8_t c = (uint8_t)t[i];
        if (c < 33 || c == 127) return false;
    }
    return true;
}

bool ksl_valid_v1(const char *t) {
    size_t len = strlen(t);
    if (len < 12 || len > 1048576 || t[len - 1] != '\n') return false;
    size_t ee = line_end(t, len, 5);
    if (!has_prefix(t, 0, len, "KSL1\n") || !has_prefix(t, 5, ee, "entry ")) return false;
    if (!ksl_source_path(t + 11, ee - 11)) return false;
    size_t i = ee + 1;
    int roots = 0, files = 0;
    const char *prev = "";
    size_t prev_len = 0;
    while (i < len) {
        size_t e = line_end(t, len, i);
        if (has_prefix(t, i, e, "root ")) {
            if (files != 0 || roots >= 16) return false;
            const char *p = t + i + 5;
            size_t plen = e - (i + 5);
            if (!ksl_path_v1(p, plen) || root_seen(t, len, ee + 1, i, p, plen)) return false;
            roots++;
        } else if ((e - i) > 70 && has_prefix(t, i, e, "file ") && t[i + 69] == ' ' && is_hex64(t, i + 5)) {
            const char *p = t + i + 70;
            size_t plen = e - (i + 70);
            if (!ksl_source_path(p, plen) || files >= 256 || span_cmp(p, plen, prev, prev_len) <= 0) return false;
            prev = p;
            prev_len = plen;
            files++;
        } else {
            return false;
        }
        i = e + 1;
    }
    return files > 0;
}

bool ksl_valid_v2(const char *t) {
    size_t len = strlen(t);
    if (len < 12 || len > 1048576 || t[len - 1] != '\n') return false;
    size_t ee = line_end(t, len, 5);
    if (!has_prefix(t, 0, len, "KSL2\n") || !has_prefix(t, 5, ee, "entry ")) return false;
    if (!ksl_path_v2(t + 11, ee - 11) || ksl_path_mappings(t, len, t + 11, ee - 11) != 1) return false;
    size_t i = ee + 1;
    int modules = 0, files = 0;
    const char *pn = "", *pp = "";
    size_t pnl = 0, ppl = 0;
    while (i < len) {
        size_t e = line_end(t, len, i);
        if (has_prefix(t, i, e, "module ")) {
            size_t sp = ksl_space(t, i + 7, e);
            const char *nm = t + i + 7;
            size_t nml = sp - (i + 7);
            const char *p = t + sp + 1;
            size_t plen = e - (sp + 1);
            char hx[65];
            if (files != 0 || modules >= 256 || sp >= e || !ksl_mod_name(t, i + 7, sp)) return false;
            if (span_cmp(nm, nml, pn, pnl) <= 0) return false;
            if (!ksl_path_v2(p, plen) || ksl_path_mappings(t, len, p, plen) != 1) return false;
            if (!ksl_hash_span(t, len, p, plen, hx)) return false;
            pn = nm; pnl = nml;
            modules++;
        } else if ((e - i) > 70 && has_prefix(t, i, e, "file ") && t[i + 69] == ' ' && is_hex64(t, i + 5)) {
            const char *p = t + i + 70;
            size_t plen = e - (i + 70);
            if (files >= 256 || !ksl_path_v2(p, plen) || span_cmp(p, plen, pp, ppl) <= 0) return false;
            if (ksl_path_mappings(t, len, p, plen) != 1) return false;
            pp = p; ppl = plen;
            files++;
        } else {
            return false;
        }
        i = e + 1;
    }
    return modules > 0 && modules == files;
}

bool ksl_valid(const char *t) {
    return has_prefix(t, 0, strlen(t), "KSL2\n") ? ksl_valid_v2(t) : ksl_valid_v1(t);
}

int64_t ksl_file_count(const char *t) {
    size_t len = strlen(t);
    size_t i = line_end(t, len, 5) + 1;
    int64_t count = 0;
    while (i < len) {
        size_t e = line_end(t, len, i);
        if (has_prefix(t, i, e, "file ")) count++;
        i = e + 1;
    }
    return count;
}

bool ksl_check_text(const char *t, const char *path, const char *content) {
    char expected[65], actual[65];
    if (!ksl_hash_span(t, strlen(t), path, strlen(path), expected)) return false;
    sha256_text(content, actual);
    return strcmp(expected, actual) == 0;
}
