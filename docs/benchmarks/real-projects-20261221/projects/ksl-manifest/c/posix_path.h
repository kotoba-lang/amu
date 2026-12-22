#ifndef KSLBENCH_POSIX_PATH_H
#define KSLBENCH_POSIX_PATH_H

char *pp_basename(const char *p);
char *pp_dirname(const char *p);
char *pp_normalize(const char *p);
char *pp_join(const char *a, const char *b);

#endif
