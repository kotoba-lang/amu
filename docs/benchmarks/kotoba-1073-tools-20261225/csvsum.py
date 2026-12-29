import csv, decimal, sys
def main():
    if len(sys.argv) < 2:
        print("usage: csvsum COLUMN [FILE]", file=sys.stderr); return 2
    f = open(sys.argv[2], newline="") if len(sys.argv) > 2 else sys.stdin
    rows = csv.reader(f); head = next(rows, [])
    if sys.argv[1] not in head:
        print(f"csvsum: there is no column {sys.argv[1]}", file=sys.stderr); return 1
    k, total = head.index(sys.argv[1]), decimal.Decimal(0)
    for row in rows:
        if not row: continue
        text = row[k].strip() if k < len(row) else ""
        try: total += decimal.Decimal(text or "0")
        except decimal.InvalidOperation:
            print(f'csvsum: line {rows.line_num}: "{text}" is not a number', file=sys.stderr); return 1
    text = f"{total:f}"
    print(text.rstrip("0").rstrip(".") if "." in text else text); return 0
sys.exit(main())
