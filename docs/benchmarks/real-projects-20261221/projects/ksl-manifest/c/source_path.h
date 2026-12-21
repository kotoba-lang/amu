#ifndef KSLBENCH_SOURCE_PATH_H
#define KSLBENCH_SOURCE_PATH_H

#include <stdbool.h>

bool sp_retired_source(const char *path);
bool sp_admit_source(const char *path);
char *sp_resolve_module_path(const char *root, const char *mod_name);

#endif
