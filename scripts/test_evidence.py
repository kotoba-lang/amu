#!/usr/bin/env python3
"""Tests of scripts/evidence.py in a small temporary repository. No network."""
import contextlib
import hashlib
import io
from pathlib import Path
import subprocess
import tempfile
import unittest

import evidence

BIG = b"raw output\n" * 20
NAME = "docs/evidence/run/raw.txt"


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name).resolve()
        self.git("init", "-q")
        self.git("config", "user.name", "test")
        self.git("config", "user.email", "test@example.invalid")
        self.write(NAME, BIG)
        self.write("docs/evidence/run/README.md", b"summary\n")
        self.write(evidence.EXCEPTIONS, b"# none\n")
        self.commit()
        self.quiet(evidence.retire, "HEAD", [NAME], self.root)
        self.commit()

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.root), *args], check=True, stdout=subprocess.DEVNULL)

    def commit(self):
        self.git("add", "-A")
        self.git("-c", "commit.gpgsign=false", "commit", "-q", "-m", "x")

    def write(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def quiet(self, function, *args):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return function(*args)

    def problems(self, **limits):
        return evidence.find_problems(evidence.tracked_files(self.root), evidence.read_exceptions(self.root),
                                      evidence.manifests(self.root), **limits)

    def test_retire_removes_the_file_and_records_it(self):
        self.assertFalse((self.root / NAME).exists())
        size, digest, commit = evidence.manifests(self.root)[NAME]
        self.assertEqual((size, digest), (len(BIG), hashlib.sha256(BIG).hexdigest()))
        self.assertRegex(commit, "^[0-9a-f]{40}$")

    def test_fetch_a_folder_from_history_and_clean_it_again(self):
        def no_network(name, row):
            self.fail("must come from the local history")
        self.assertEqual(self.quiet(evidence.fetch, ["docs/evidence/run"], self.root, no_network), 0)
        self.assertEqual((self.root / NAME).read_bytes(), BIG)
        self.quiet(evidence.clean, evidence.EVIDENCE, self.root)
        self.assertFalse((self.root / NAME).exists())
        self.assertTrue((self.root / "docs/evidence/run/README.md").exists())

    def lose_history(self):
        manifest = self.root / "docs/evidence/run" / evidence.MANIFEST
        commit = evidence.manifests(self.root)[NAME][2]
        manifest.write_text(manifest.read_text().replace(commit, "0" * 40))

    def test_download_is_used_without_history_and_checked(self):
        self.lose_history()
        self.assertEqual(self.quiet(evidence.fetch, [NAME], self.root, lambda name, row: b"wrong"), 1)
        self.assertFalse((self.root / NAME).exists())
        self.assertEqual(self.quiet(evidence.fetch, [NAME], self.root, lambda name, row: BIG), 0)
        self.assertEqual((self.root / NAME).read_bytes(), BIG)

    def test_fetch_never_overwrites_other_content(self):
        self.write(NAME, b"mine")
        self.assertEqual(self.quiet(evidence.fetch, [NAME], self.root), 1)
        self.assertEqual((self.root / NAME).read_bytes(), b"mine")

    def test_ensure_fetches_only_listed_files(self):
        evidence.ensure(self.root / NAME, root=self.root)
        self.assertEqual((self.root / NAME).read_bytes(), BIG)
        with self.assertRaises(evidence.EvidenceError):
            evidence.ensure(self.root / "docs/evidence/run/unknown.txt", root=self.root)

    def test_check_finds_a_new_large_file_unless_it_is_allowed(self):
        self.assertEqual(self.problems(file_limit=1000), [])
        self.write("docs/new.bin", b"x" * 1500)
        self.git("add", "docs/new.bin")
        self.assertEqual(len(self.problems(file_limit=1000)), 1)
        self.write(evidence.EXCEPTIONS, b"docs/*.bin\t1400\ttoo small\n")
        self.assertEqual(len(self.problems(file_limit=1000)), 1)
        self.write(evidence.EXCEPTIONS, b"docs/*.bin\t1500\tenough\n")
        self.assertEqual(self.problems(file_limit=1000), [])

    def test_check_finds_a_committed_copy_and_a_large_tree(self):
        self.assertEqual(len(self.problems(tree_limit=100)), 1)
        self.write(NAME, BIG)
        self.git("add", NAME)
        self.assertIn("tracked again", self.problems()[0])

    def test_broken_manifest_lines_are_refused(self):
        manifest = self.root / "docs/evidence/run" / evidence.MANIFEST
        good = manifest.read_text()
        for bad in (good.replace("raw.txt\t", "../../../raw.txt\t"), good.replace("\t220\t", "\tx\t"),
                    good + good.splitlines()[1] + "\n", "nothing\n"):
            manifest.write_text(bad)
            with self.assertRaises(evidence.EvidenceError):
                evidence.manifests(self.root)


if __name__ == "__main__":
    unittest.main()
