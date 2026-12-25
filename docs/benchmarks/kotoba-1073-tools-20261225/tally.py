import sys
def measure(data): return [data.count(b"\n"), len(data.split()), len(data)]
def show(n, option, name):
    print(str(n["lwc".index(option[1])]) if option else " ".join(map(str, n)), end=name + "\n")
def main():
    args = sys.argv[1:]
    option = args.pop(0) if args and args[0] in ("-l", "-w", "-c") else ""
    if not args:
        show(measure(sys.stdin.buffer.read()), option, ""); return 0
    total, code = [0, 0, 0], 0
    for name in args:
        try:
            with open(name, "rb") as f: n = measure(f.read())
        except OSError as e:
            print(f"tally: {name}: {e.strerror}", file=sys.stderr); code = 1; continue
        show(n, option, " " + name); total = [a + b for a, b in zip(total, n)]
    if len(args) > 1: show(total, option, " total")
    return code
sys.exit(main())
