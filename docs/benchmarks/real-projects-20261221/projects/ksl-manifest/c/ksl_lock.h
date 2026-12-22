#ifndef KSLBENCH_KSL_LOCK_H
#define KSLBENCH_KSL_LOCK_H

#include <stdbool.h>
#include <stdint.h>

bool ksl_valid_v1(const char *text);
bool ksl_valid_v2(const char *text);
bool ksl_valid(const char *text);
int64_t ksl_file_count(const char *text);
bool ksl_check_text(const char *text, const char *path, const char *content);

#endif
