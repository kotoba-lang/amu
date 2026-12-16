import contextlib
import io
from json import dumps
from pathlib import Path
import unittest
from unittest.mock import patch

import receipt_privacy as privacy


class ReceiptCustodyTest(unittest.TestCase):
    def test_original_and_public_copy_must_match_redaction_with_valid_pins(self):
        for suffix, original, published in [
            (".json", b'{"path":"/Users/synthetic/work"}', b'{"path":"<host-home>/work"}'),
            (".txt", b"argv=/Users/synthetic/work\n", b"argv=<host-home>/work\n"),
        ]:
            for matches in (True, False):
                with self.subTest(suffix=suffix, matches=matches):
                    path = Path(f"docs/evidence/fixture{suffix}")
                    public = published if matches else published.replace(b"/work", b"/other")
                    manifest = {
                        "schema": "amu.evidence-receipt-path-redactions.v1",
                        "originalGitRevision": "0" * 40,
                        "copies": {path.as_posix(): {
                            "original": privacy.custody_pin(original),
                            "published": privacy.custody_pin(public),
                        }},
                    }
                    with (patch.object(Path, "read_bytes", side_effect=[dumps(manifest).encode(), public]),
                          patch("receipt_privacy.subprocess.check_output", return_value=original),
                          contextlib.redirect_stdout(io.StringIO()) as output):
                        failed = privacy.verify_custody([path], originals=True)
                    self.assertEqual(failed, not matches)
                    if not matches:
                        self.assertIn("published copy differs from redacted original", output.getvalue())
