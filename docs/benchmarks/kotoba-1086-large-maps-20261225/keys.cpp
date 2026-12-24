// the same work with std::map
#include <map>
#include <cstdio>
#include <cstdint>
static inline int64_t key(int64_t i) { return KEY; }
int main() {
  const int64_t N = 1000000; std::map<int64_t, int64_t> m;
  for (int64_t i = 0; i < N; i++) m[key(i)] = i;
  int64_t s = 0; for (int64_t i = 0; i < N; i++) { auto p = m.find(key(i)); s += p == m.end() ? -1 : p->second; }
  std::printf("%zu %lld\n", m.size(), (long long)s);
}
