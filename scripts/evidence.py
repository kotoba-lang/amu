#!/usr/bin/env python3
"""Large measurement records: list them, fetch them back, keep new ones out.

Big raw files from old measurements are not in the working tree any more. They are
still in the Git history. Each folder under docs/evidence that lost files has a
REMOVED.tsv with one line per file: path, size, SHA-256 and a link to the commit
that has it.

  python3 scripts/evidence.py list  [PATH]        what was moved out, and how big it is
  python3 scripts/evidence.py fetch PATH...       bring a file or a whole folder back
  python3 scripts/evidence.py clean [PATH]        delete fetched files again
  python3 scripts/evidence.py check               the CI check: no new large files
  python3 scripts/evidence.py retire COMMIT PATH...   move tracked files out of the tree

fetch puts each file at its old path and compares size and SHA-256 before it
writes. It takes the file from the local Git history when it is there, and from
GitHub otherwise. Python 3.9 or newer, no packages needed.
"""
import argparse
import concurrent.futures
import fnmatch
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = "docs/evidence"
MANIFEST = "REMOVED.tsv"
HEADER = "path\tbytes\tsha256\tlink"
LINK = "https://github.com/kotoba-lang/amu/blob/"
RAW = "https://raw.githubusercontent.com/kotoba-lang/amu/"
EXCEPTIONS = "scripts/large-files.tsv"

# Why 100 kB: a page of results, a script or a JSON summary is almost always smaller, and
# GitHub still shows a file of that size. What was above it was raw output and archives:
# 2% of the files, 80% of the bytes.
FILE_LIMIT = 100_000
# Many files just below the limit add up as well, so the whole tree has a ceiling too.
TREE_LIMIT = 150_000_000


class EvidenceError(Exception):
    pass


def git(*args, root=ROOT):
    return subprocess.run(["git", "-C", str(root), *args], check=True, stdout=subprocess.PIPE).stdout


def read_manifest(path, root=ROOT):
    """Rows of one REMOVED.tsv as {repository path: (bytes, sha256, commit)}."""
    lines = path.read_text(encoding="utf-8").splitlines()
    if not lines or lines[0] != HEADER:
        raise EvidenceError(f"{path}: the first line must be the column names")
    folder = path.parent.relative_to(root).as_posix()
    rows = {}
    for number, line in enumerate(lines[1:], 2):
        fields = line.split("\t")
        name = f"{folder}/{fields[0]}"
        match = re.fullmatch(re.escape(LINK) + "([0-9a-f]{40})/(.+)", fields[-1])
        if (len(fields) != 4 or not match or match[2] != name or ".." in name.split("/")
                or not fields[1].isdigit() or not re.fullmatch("[0-9a-f]{64}", fields[2]) or name in rows):
            raise EvidenceError(f"{path}:{number}: not a valid line")
        rows[name] = (int(fields[1]), fields[2], match[1])
    return rows


def manifests(root=ROOT):
    """All removed files. Folders are one level below docs/evidence."""
    rows = {}
    for path in sorted((root / EVIDENCE).glob("*/" + MANIFEST)) + sorted((root / EVIDENCE).glob(MANIFEST)):
        rows.update(read_manifest(path, root))
    return rows


def repo_path(value, root=ROOT):
    """The repository path of docs/evidence/... (from anywhere) or of any other local path."""
    path = root / value if str(value).startswith(EVIDENCE) else Path.cwd() / value
    path = Path(os.path.normpath(path))
    try:
        return path.relative_to(root).as_posix()
    except ValueError:
        raise EvidenceError(f"{value} is outside the repository") from None


def select(rows, wanted):
    if wanted in ("", "."):
        return dict(rows)
    return {name: row for name, row in rows.items() if name == wanted or name.startswith(wanted + "/")}


def matches(data, row):
    return len(data) == row[0] and hashlib.sha256(data).hexdigest() == row[1]


def from_history(name, row, root):
    env = dict(os.environ, GIT_NO_LAZY_FETCH="1")
    result = subprocess.run(["git", "-C", str(root), "cat-file", "blob", f"{row[2]}:{name}"],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env)
    return result.stdout if result.returncode == 0 and matches(result.stdout, row) else None


def download(name, row, attempts=4):
    url = RAW + row[2] + "/" + urllib.request.quote(name)
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(url, timeout=60) as response:
                data = response.read(row[0] + 1)
            if matches(data, row):
                return data
            error = "size or SHA-256 differs"
        except (urllib.error.URLError, OSError) as problem:
            error = str(problem)
        if attempt + 1 < attempts:
            time.sleep(2 ** attempt)
    raise EvidenceError(f"{name}: cannot fetch {url}: {error}")


def fetch_one(name, row, root=ROOT, get=download):
    target = root / name
    if target.is_file():
        if matches(target.read_bytes(), row):
            return "present"
        raise EvidenceError(f"{name} exists with other content; move it away first")
    data = from_history(name, row, root) or get(name, row)
    if not matches(data, row):
        raise EvidenceError(f"{name}: size or SHA-256 differs")
    target.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=target.parent)
    with os.fdopen(handle, "wb") as stream:
        stream.write(data)
    os.chmod(temporary, 0o644)
    os.replace(temporary, target)
    return "fetched"


def ensure(*paths, root=ROOT):
    """For scripts: make sure these files are on disk, fetch the ones that were moved out."""
    rows = None
    for path in paths:
        if not Path(path).is_file():
            rows = manifests(root) if rows is None else rows
            name = repo_path(path, root)
            if name not in rows:
                raise EvidenceError(f"{name} does not exist and is not in a {MANIFEST}")
            fetch_one(name, rows[name], root)


def fetch(paths, root=ROOT, get=download):
    rows = manifests(root)
    chosen = {}
    for value in paths:
        found = select(rows, repo_path(value, root))
        if not found:
            raise EvidenceError(f"{value}: no removed file has this path")
        chosen.update(found)
    failed = []
    counts = {"fetched": 0, "present": 0}
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        jobs = {pool.submit(fetch_one, name, row, root, get): name for name, row in chosen.items()}
        for job in concurrent.futures.as_completed(jobs):
            try:
                counts[job.result()] += 1
            except EvidenceError as error:
                failed.append(str(error))
    for error in sorted(failed):
        print(error, file=sys.stderr)
    size = sum(row[0] for row in chosen.values())
    print(f"{counts['fetched']} fetched, {counts['present']} already there, {len(failed)} failed "
          f"({size / 1e6:.1f} MB, SHA-256 checked)")
    return 1 if failed else 0


def clean(path, root=ROOT):
    tracked = {name for name, _ in tracked_files(root)}
    count = 0
    for name, row in select(manifests(root), repo_path(path, root)).items():
        target = root / name
        if name not in tracked and target.is_file() and matches(target.read_bytes(), row):
            target.unlink()
            count += 1
    print(f"{count} fetched files deleted")
    return 0


def tracked_files(root=ROOT):
    """(path, bytes) of every file in the Git index, without the submodules."""
    entries = [item.split(b"\t", 1) for item in git("ls-files", "-s", "-z", root=root).split(b"\0") if item]
    entries = [(meta.split()[1], name.decode()) for meta, name in entries if not meta.startswith(b"160000")]
    sizes = subprocess.run(["git", "-C", str(root), "cat-file", "--batch-check=%(objectsize)"], check=True,
                           input=b"\n".join(blob for blob, _ in entries) + b"\n", stdout=subprocess.PIPE).stdout.split()
    return [(name, int(size)) for (_, name), size in zip(entries, sizes)]


def read_exceptions(root=ROOT):
    rows = []
    for number, line in enumerate((root / EXCEPTIONS).read_text(encoding="utf-8").splitlines(), 1):
        if not line or line.startswith("#"):
            continue
        fields = line.split("\t")
        if len(fields) != 3 or not fields[1].isdigit() or not fields[2].strip():
            raise EvidenceError(f"{EXCEPTIONS}:{number}: need pattern, largest size in bytes, reason")
        rows.append((fields[0], int(fields[1])))
    return rows


def find_problems(files, exceptions, removed, file_limit=FILE_LIMIT, tree_limit=TREE_LIMIT):
    problems = []
    for name, size in files:
        if name in removed:
            problems.append(f"{name}: listed in {MANIFEST} but tracked again. "
                            "Run: git rm --cached <file> (a fetched copy must not be committed)")
        if size > file_limit:
            limit = max([file_limit] + [largest for pattern, largest in exceptions if fnmatch.fnmatchcase(name, pattern)])
            if size > limit:
                problems.append(f"{name}: {size:,} bytes, the limit is {limit:,}")
    total = sum(size for _, size in files)
    if total > tree_limit:
        problems.append(f"the whole tree has {total:,} bytes, the limit is {tree_limit:,}")
    return problems


def check(root=ROOT):
    files = tracked_files(root)
    removed = manifests(root)
    problems = find_problems(files, read_exceptions(root), removed)
    for problem in problems:
        print(problem)
    if problems:
        print("\nKeep the summary in the repository and leave the raw data out. docs/evidence/README.md says how.")
        return 1
    print(f"{len(files)} files, {sum(size for _, size in files) / 1e6:.1f} MB; "
          f"{len(removed)} files moved out ({sum(row[0] for row in removed.values()) / 1e6:.1f} MB)")
    return 0


def retire(commit, paths, root=ROOT):
    commit = git("rev-parse", "--verify", commit + "^{commit}", root=root).decode().strip()
    by_folder = {}
    for value in paths:
        name = repo_path(value, root)
        parts = name.split("/")
        if not name.startswith(EVIDENCE + "/") or any(mark in name for mark in "\t\n#?%"):
            raise EvidenceError(f"{name}: only files under {EVIDENCE} with plain names can be moved out")
        data = (root / name).read_bytes()
        if git("rev-parse", f"{commit}:{name}", root=root) != git("hash-object", "--no-filters", name, root=root):
            raise EvidenceError(f"{name}: commit {commit[:12]} has other content")
        folder = "/".join(parts[:3]) if len(parts) > 3 else EVIDENCE
        by_folder.setdefault(folder, {})[name] = (len(data), hashlib.sha256(data).hexdigest(), commit)
    count = 0
    for folder, new in by_folder.items():
        path = root / folder / MANIFEST
        rows = dict(read_manifest(path, root) if path.is_file() else {}, **new)
        path.write_text(HEADER + "\n" + "".join(
            f"{name[len(folder) + 1:]}\t{size}\t{digest}\t{LINK}{source}/{name}\n"
            for name, (size, digest, source) in sorted(rows.items())), encoding="utf-8")
        for name in new:
            (root / name).unlink()
        count += len(new)
    print(f"{count} files moved out of the tree; review and commit with: git add -A {EVIDENCE}")
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("list", "clean"):
        commands.add_parser(name).add_argument("path", nargs="?", default=str(ROOT / EVIDENCE))
    commands.add_parser("fetch").add_argument("paths", nargs="+")
    commands.add_parser("check")
    sub = commands.add_parser("retire")
    sub.add_argument("commit")
    sub.add_argument("paths", nargs="+", help="files, or - to read one path per line")
    args = parser.parse_args(argv)
    try:
        if args.command == "list":
            for name, row in sorted(select(manifests(), repo_path(args.path)).items()):
                print(f"{row[0]:>11,}  {name}")
            return 0
        if args.command == "fetch":
            return fetch(args.paths)
        if args.command == "clean":
            return clean(args.path)
        if args.command == "retire":
            return retire(args.commit, sys.stdin.read().splitlines() if args.paths == ["-"] else args.paths)
        return check()
    except EvidenceError as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
