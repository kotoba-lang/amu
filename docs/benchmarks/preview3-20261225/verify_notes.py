#!/usr/bin/env python3
"""Verify testable sentences of release/notes-v0.1.0-preview.3.md on macOS or Linux."""
import json
import os
import pathlib
import platform
import subprocess
import sys
import tempfile

IS_MAC = sys.platform == "darwin"


def run_cmd(cmd, cwd, env, timeout=20):
    try:
        p = subprocess.run(cmd, cwd=str(cwd), env=env, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return "timeout", "", ""


def main():
    amu = os.path.abspath(sys.argv[1])
    out_json = pathlib.Path(sys.argv[2])
    rows = []

    with tempfile.TemporaryDirectory(prefix="p3-notes-") as td:
        work = pathlib.Path(td)
        home = work / "home"
        home.mkdir(mode=0o700)
        env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "TMPDIR": str(work)}

        def check_case(key, sentence, fn):
            try:
                got, ok = fn()
            except Exception as e:
                got, ok = f"EXCEPTION: {e}", False
            rows.append({"key": key, "sentence": sentence, "got": got, "ok": ok})
            mark = "PASS" if ok else "FAIL"
            print(f"[{mark}] {key}: {got}", flush=True)

        # Try it: hello.kotoba
        def t_hello():
            fp = work / "hello.kotoba"
            fp.write_text("(ns hello (:export [main])) (defn main [] :i64 42)\n")
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            return f"rc={rc} out={so.strip()!r} err={se.strip()!r}", (rc == 0 and so == "42\n")
        check_case("try-hello", "hello.kotoba prints 42", t_hello)

        # Try it: words.kotoba
        def t_words():
            fp = work / "words.kotoba"
            fp.write_text(
                '(ns words (:export [main]))\n\n'
                '(defn main [] :i64\n'
                '  (let [words (string-split "pear fig apple" " ")]\n'
                '    (println (string-join ", " (sort words)))\n'
                '    (println (reduce + 0 (for [w words] (string-length w))) "letters")\n'
                '    0))\n'
            )
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            want = "apple, fig, pear\n12 letters\n0\n"
            return f"rc={rc} out={so!r} err={se.strip()!r}", (rc == 0 and so == want)
        check_case("try-words", "words.kotoba prints apple, fig, pear / 12 letters / 0", t_words)

        # What is new: first names
        def t_first_names():
            fp = work / "names.kotoba"
            fp.write_text(
                '(ns names (:export [main]))\n'
                '(defn main [] :i64\n'
                '  (let [xs (sort (range 4))\n'
                '        s (string-trim "  hi  ")\n'
                '        parts (string-split "a,b" ",")]\n'
                '    (print (str (first xs) "," (second xs) "," (last xs) ","))\n'
                '    (println (min 3 7) (max 3 7) (abs -5) (even? 4) (odd? 3) s (count parts))\n'
                '    (doseq [x [1]] (println "d" x))\n'
                '    (dotimes [i 1] (println "t" i))\n'
                '    (reduce + 0 (for [i xs] i))))\n'
            )
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            return f"rc={rc} out={so!r} err={se.strip()!r}", (rc == 0 and so.endswith("6\n"))
        check_case("new-names", "println/print/str/first/second/last/sort/range/for/doseq/dotimes/min/max/abs/even?/odd?/string-split/string-trim", t_first_names)

        # What is new: hint on nonexistent name
        def t_hint():
            fp = work / "hint.kotoba"
            fp.write_text('(ns h (:export [main]))\n(defn main [] :i64 (string-length (subs "abc" 0 1)))\n')
            rc, so, se = run_cmd([amu, "check", str(fp)], work, env)
            return f"rc={rc} err={se.strip()!r}", (rc != 0 and "string-substring" in se)
        check_case("new-hint", "error hints what to write instead (subs -> string-substring)", t_hint)

        # What is new: stop says why + exit 120
        def t_stop_oob():
            fp = work / "oob.kotoba"
            fp.write_text(
                '(ns s (:export [main]))\n'
                '(defn- zero [] :i64 (- (string-length "abc") 3))\n'
                '(defn main [] :i64 (vector-at [1 2 3] (+ 7 (zero))))\n'
            )
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            txt = so + se
            return f"rc={rc} txt={txt.strip()!r}", (rc == 120 and "program stopped: position outside a vector, list or string" in txt)
        check_case("new-stop-oob", "stop prints sentence and exits 120", t_stop_oob)

        # What is new: capabilities (library + entry limit + check --capabilities + exit 126)
        def t_caps():
            pdir = work / "cproj"
            pdir.mkdir()
            (pdir / "lib.kotoba").write_text(
                '(ns lib (:export [dial]))\n'
                '(defn dial [] :i64 (string-length (typed-cap-call :net/dial :string :string "127.0.0.1:9")))\n'
            )
            (pdir / "app.kotoba").write_text(
                '(ns app (:require [lib :as l]) (:export [main]))\n'
                '(defn main [] :i64 (l/dial))\n'
            )
            rc1, so1, se1 = run_cmd([amu, "check", "app.kotoba", "--source-path", "."], pdir, env)
            rc2, so2, se2 = run_cmd([amu, "check", "app.kotoba", "--source-path", ".", "--capabilities"], pdir, env)
            rc3, so3, se3 = run_cmd([amu, "run", "app.kotoba", "--source-path", "."], pdir, env)
            (pdir / "app2.kotoba").write_text(
                '(ns app2 (:require [lib :as l]) (:capabilities [:io/write]) (:export [main]))\n'
                '(defn main [] :i64 (l/dial))\n'
            )
            rc4, so4, se4 = run_cmd([amu, "check", "app2.kotoba", "--source-path", "."], pdir, env)
            ok = (
                rc1 == 0 and ":net/dial" in so1 and "lib.kotoba" in so1
                and rc2 == 0 and ":net/dial" in so2
                and rc3 == 126 and "program stopped: it asked for :net/dial, which is not allowed" in (so3 + se3)
                and rc4 != 0 and "E2176" in (so4 + se4) and "lib.kotoba" in (so4 + se4)
            )
            return f"chk={rc1}:{so1.strip()!r} caps={rc2}:{so2.strip()!r} run={rc3}:{(so3+se3).strip()!r} lim={rc4}:{se4.strip()!r}", ok
        check_case("new-caps-lib", "check warns on lib :net/dial; --capabilities lists it; run exits 126; entry limit refuses lib with E2176", t_caps)

        # What is new: runtime profiles (multi-file check/compile/run)
        def t_profiles():
            pdir = work / "mproj"
            pdir.mkdir()
            (pdir / "helper.kotoba").write_text('(ns helper (:export [val]))\n(defn val [] :i64 42)\n')
            (pdir / "entry.kotoba").write_text('(ns entry (:require [helper :as h]) (:export [main]))\n(defn main [] :i64 (h/val))\n')
            res = {}
            ok = True
            for prof in ("amu-program", "amu-program-fs35", "amu-command", "amu-command-fs35"):
                outb = pdir / f"bin-{prof}"
                rc, so, se = run_cmd([amu, "compile", "entry.kotoba", "--source-path", ".", "--runtime-profile", prof, "-o", str(outb)], pdir, env)
                res[prof] = f"rc={rc}"
                if rc != 0:
                    res[prof] += f":{se.strip()[:80]}"
                    ok = False
            rcr, sor, ser = run_cmd([amu, "run", "entry.kotoba", "--source-path", "."], pdir, env)
            res["run"] = f"rc={rcr}:out={sor.strip()!r}"
            ok = ok and rcr == 0 and sor == "42\n"
            return json.dumps(res), ok
        check_case("new-multifile-profiles", "multi-file check/compile/run with --source-path and --runtime-profile", t_profiles)

        # Wrong answers #1915: equal sets and maps from EDN in different order
        def t_1915():
            fp = work / "edn_eq.kotoba"
            fp.write_text(
                '(ns e (:export [main]))\n'
                '(defn main [] :i64\n'
                '  (let [m1 (document-edn-read "{:a 1 :b 2}")\n'
                '        m2 (document-edn-read "{:b 2 :a 1}")\n'
                '        s1 (document-edn-read "#{1 2 3}")\n'
                '        s2 (document-edn-read "#{3 1 2}")]\n'
                '    (if (and (document-equal? m1 m2) (document-equal? s1 s2)) 1 0)))\n'
            )
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            return f"rc={rc} out={so.strip()!r} err={se.strip()!r}", (rc == 0 and so == "1\n")
        check_case("fix-1915-edn-eq", "equal sets and maps read from EDN compare equal (#1915)", t_1915)

        # Wrong answers #2005: float too large for i64 stops cleanly
        def t_2005():
            fp = work / "f64_big.kotoba"
            fp.write_text(
                '(ns f (:export [main]))\n'
                '(defn- zero [] :i64 (- (string-length "abc") 3))\n'
                '(defn main [] :i64 (f64-to-i64-truncating (f64-from-bits (+ 9218868437227405312 (zero)))))\n'
            )
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env)
            txt = so + se
            return f"rc={rc} txt={txt.strip()!r}", (rc == 120 and "number does not fit in an integer" in txt)
        check_case("fix-2005-f64-oob", "NaN/overflow f64->i64 stops with exit 120 (#2005)", t_2005)

        # Wrong answers #1894: multi-file wrong main signature refused
        def t_1894():
            pdir = work / "badmain"
            pdir.mkdir()
            (pdir / "lib.kotoba").write_text('(ns lib (:export [x]))\n(defn x [] :i64 1)\n')
            (pdir / "entry.kotoba").write_text('(ns entry (:require [lib :as l]) (:export [main]))\n(defn main [] :string "hi")\n')
            rc1, so1, se1 = run_cmd([amu, "check", "entry.kotoba", "--source-path", "."], pdir, env)
            rc2, so2, se2 = run_cmd([amu, "compile", "entry.kotoba", "--source-path", ".", "-o", "bm"], pdir, env)
            rc3, so3, se3 = run_cmd([amu, "run", "entry.kotoba", "--source-path", "."], pdir, env)
            ok = (rc1 != 0 and rc2 != 0 and rc3 != 0)
            return f"chk={rc1}:{se1.strip()[:80]} cmp={rc2} run={rc3}", ok
        check_case("fix-1894-bad-main", "multi-file main returning :string refused on check/compile/run (#1894)", t_1894)

        # What is new: maps and sets can grow (10,000 different words + timing, and 10,000 set items)
        def t_grow_maps_sets():
            import time as _t
            fm = work / "map10k.kotoba"
            fm.write_text(
                '(ns m (:export [main]))\n'
                '(defn main [] :i64\n'
                '  (loop [m (typed-map-new [:map :string :i64]) i 0]\n'
                '    (if (= i 10000) (count m)\n'
                '      (recur (assoc m (str "w" i) (+ 1 (get m (str "w" i) 0))) (+ i 1)))))\n'
            )
            cb = work / "map10k_bin"
            rc_c, so_c, se_c = run_cmd([amu, "compile", str(fm), "-o", str(cb)], work, env)
            if rc_c != 0:
                return f"map10k compile failed rc={rc_c}: {se_c.strip()[:120]}", False
            t0 = _t.perf_counter()
            rcm, som, sem = run_cmd([str(cb)], work, env, timeout=20)
            dt_map = _t.perf_counter() - t0
            fs = work / "set10k.kotoba"
            fs.write_text(
                '(ns s (:export [main]))\n'
                '(defn main [] :i64\n'
                '  (loop [s (typed-set-new [:set :string]) i 0]\n'
                '    (if (= i 10000) (count s)\n'
                '      (recur (conj s (str "w" i)) (+ i 1)))))\n'
            )
            rcs, sos, ses = run_cmd([amu, "run", str(fs)], work, env, timeout=20)
            ok = (rcm == 0 and som == "10000\n") and (rcs == 0 and sos == "10000\n")
            return f"map10k={rcm}:{som.strip()!r} ({dt_map:.3f}s run) set10k={rcs}:{sos.strip()!r} {sem.strip()[:60]} {ses.strip()[:60]}".strip(), ok
        check_case("new-grow-maps-sets", "maps and sets grow to 10,000 entries/items (0.14s on Mac mini)", t_grow_maps_sets)

        # Known: map literal max 31 entries, set literal max 32 items
        def t_literal_limit():
            mpairs = " ".join(f'"{i}" {i}' for i in range(32))
            fm = work / "maplit32.kotoba"
            fm.write_text(f'(ns m (:export [main]))\n(defn main [] :i64 (count {{{mpairs}}}))\n')
            rcm, som, sem = run_cmd([amu, "run", str(fm)], work, env)
            sitems = " ".join(f'"{i}"' for i in range(33))
            fs = work / "setlit33.kotoba"
            fs.write_text(f'(ns s (:export [main]))\n(defn main [] :i64 (count #{{{sitems}}}))\n')
            rcs, sos, ses = run_cmd([amu, "run", str(fs)], work, env)
            return f"maplit32={rcm}:{(som+sem).strip()[:100]!r} setlit33={rcs}:{(sos+ses).strip()[:100]!r}", (rcm != 0 and rcs != 0)
        check_case("known-map-set-literal", "map literal >31 entries and set literal >32 items refused", t_literal_limit)

        # Known: ~1M changes to large maps runs out of memory (check at 1,500,000 or 20s)
        def t_big_map_churn():
            fp = work / "mapchurn.kotoba"
            fp.write_text(
                '(ns m (:export [main]))\n'
                '(defn main [] :i64\n'
                '  (loop [m (loop [a (typed-map-new [:map :i64 :i64]) j 0] (if (= j 100) a (recur (assoc a j j) (+ j 1)))) i 0]\n'
                '    (if (= i 1500000) (count m)\n'
                '      (recur (assoc m (rem i 100) i) (+ i 1)))))\n'
            )
            cb = work / "mapchurn_bin"
            rcc, soc, sec = run_cmd([amu, "compile", str(fp), "-o", str(cb)], work, env)
            if rcc != 0:
                return f"compile rc={rcc}: {sec.strip()[:120]}", False
            rc, so, se = run_cmd([str(cb)], work, env, timeout=20)
            return f"rc={rc} txt={(so+se).strip()[:120]!r}", (rc == 120 and "out of memory" in (so + se))
        check_case("known-large-map-oom", "about a million changes to large maps runs out of memory (exit 120)", t_big_map_churn)

        # Known #2010: conj in loop 20,000 elements
        def t_2010():
            fp = work / "conj20k.kotoba"
            fp.write_text('(ns c (:export [main]))\n(defn main [] :i64 (vector-count (loop [v [0] n 0] (if (>= n 20000) v (recur (conj v n) (+ n 1))))))\n')
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env, timeout=20)
            txt = (so + se).strip()
            if IS_MAC:
                return f"macOS rc={rc} txt={txt!r}", (rc == 120 and "out of memory" in txt)
            return f"Linux rc={rc} txt={txt!r}", (rc == 0 and so == "20001\n")
        check_case("known-2010-conj", "macOS conj 20k OOMs (exit 120); Linux succeeds (#2010)", t_2010)

        # Known #2011: vector-assoc 20k vs vector-assoc!
        def t_2011():
            fp = work / "va20k.kotoba"
            fp.write_text('(ns v (:export [main]))\n(defn main [] :i64 (loop [v (vector-alloc 20000) i 0] (if (= i 20000) (vector-at v 19999) (recur (vector-assoc v i i) (+ i 1)))))\n')
            rc1, so1, se1 = run_cmd([amu, "run", str(fp)], work, env, timeout=20)
            fp2 = work / "va_bang.kotoba"
            fp2.write_text('(ns v (:export [main]))\n(defn main [] :i64 (loop [v (vector-alloc 20000) i 0] (if (= i 20000) (vector-at v 19999) (recur (vector-assoc! v i i) (+ i 1)))))\n')
            rc2, so2, se2 = run_cmd([amu, "run", str(fp2)], work, env, timeout=20)
            return f"assoc={rc1}:{(so1+se1).strip()[:80]!r} assoc!={rc2}:{so2.strip()!r}", (rc2 == 0 and so2 == "19999\n")
        check_case("known-2011-vector-assoc", "vector-assoc 20k hits limit/OOM; vector-assoc! prints 19999 (#2011)", t_2011)

        # Known: macOS --runtime-profile amu-command stop has signal and no reason
        if IS_MAC:
            def t_mac_cmd_stop():
                fp = work / "cmd_oob.kotoba"
                fp.write_text('(ns s (:export [main]))\n(defn- zero [] :i64 (- (string-length "abc") 3))\n(defn main [] :i64 (vector-at [1 2 3] (+ 7 (zero))))\n')
                outb = work / "cmd_oob"
                rc1, so1, se1 = run_cmd([amu, "compile", str(fp), "--runtime-profile", "amu-command", "-o", str(outb)], work, env)
                rc2, so2, se2 = run_cmd([str(outb)], work, env)
                return f"cmp={rc1} run={rc2} out={so2!r} err={se2!r}", (rc1 == 0 and rc2 != 0 and rc2 != 120 and "program stopped:" not in (so2 + se2))
            check_case("known-mac-amu-command", "macOS amu-command stop ends with signal and no reason", t_mac_cmd_stop)

        # Known: cross-target refusal
        def t_cross_target():
            fp = work / "hello.kotoba"
            rc, so, se = run_cmd([amu, "compile", str(fp), "--target", "wasm32-browser", "-o", str(work / "h.wasm")], work, env)
            return f"rc={rc} out={so.strip()[:80]!r} err={se.strip()[:120]!r}", (rc != 0)
        check_case("known-no-cross-target", "compile rejects --target wasm32-browser", t_cross_target)

        # Known Linux #2025: >60 KB env vars
        if not IS_MAC:
            def t_linux_big_env():
                fp = work / "hello.kotoba"
                big_env = dict(env)
                big_env["BIGVAR"] = "x" * 70000
                rc, so, se = run_cmd([amu, "run", str(fp)], work, big_env)
                return f"rc={rc} out={so.strip()[:80]!r} err={se.strip()[:120]!r}", (rc != 0)
            check_case("known-2025-big-env", "Linux >60 KB env ends program at start (#2025)", t_linux_big_env)

        # Limit: 5s timeout -> exit 124
        def t_timeout():
            fp = work / "spin.kotoba"
            fp.write_text('(ns s (:export [main]))\n(defn main [] :i64 (loop [i 0] (recur (+ i 1))))\n')
            rc, so, se = run_cmd([amu, "run", str(fp)], work, env, timeout=15)
            return f"rc={rc} out={so.strip()!r} err={se.strip()!r}", (rc == 124)
        check_case("limit-5s-timeout", "amu run stops after 5s with exit 124", t_timeout)

        # Limit: >1 MiB source refused
        def t_big_src():
            fp = work / "big.kotoba"
            fp.write_text("(ns b (:export [main]))\n" + (";" + "x" * 100 + "\n") * 11000 + "(defn main [] :i64 42)\n")
            rc, so, se = run_cmd([amu, "check", str(fp)], work, env)
            return f"size={fp.stat().st_size} rc={rc} err={se.strip()[:120]!r}", (rc != 0)
        check_case("limit-1mib-src", "source >1 MiB is refused", t_big_src)

    result = {"platform": platform.platform(), "amu": amu, "rows": rows}
    out_json.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    passed = sum(1 for r in rows if r["ok"])
    print(f"SUMMARY: {passed}/{len(rows)} matched notes -> {out_json}")


if __name__ == "__main__":
    main()
