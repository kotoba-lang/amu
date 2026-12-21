#ifndef KOTOBABENCH_CST_H
#define KOTOBABENCH_CST_H

#include <stddef.h>
#include <stdint.h>

typedef struct {
    int64_t *data;
    size_t len;
    size_t cap;
} VecI64;

void vec_i64_init(VecI64 *v);
void vec_i64_push(VecI64 *v, int64_t x);
void vec_i64_free(VecI64 *v);

VecI64 cst_read(const char *src, size_t len);
int64_t cst_tok_count(const VecI64 *r);

#endif
