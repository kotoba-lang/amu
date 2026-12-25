import collections, re, sys
def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 10
    data = open(sys.argv[2], "rb").read() if len(sys.argv) > 2 else sys.stdin.buffer.read()
    counts = collections.Counter(re.findall(rb"[a-z0-9'\x80-\xff]+", data.lower()))
    for word, k in sorted(counts.items(), key=lambda x: (-x[1], x[0]))[:n]:
        print(k, word.decode())
    return 0
sys.exit(main())
