"""Reproducible unguided first-try benchmark for KOTOBA-1076 (amu#2021).

Uses an OpenAI-compatible /chat/completions endpoint (local Murakumo gateway
http://127.0.0.1:18236/v1, qwen4-35b-a3b, zero secrets) with the two-sentence
no-guide prompt from bench/agent-guide/guides/no-guide.md.

Compiles and runs every generated program with `amu check` and `amu run`,
records exact error codes, whether a 1-line alternative hint appeared, and
whether retries using compiler output succeeded.
"""
import argparse
import collections
import concurrent.futures
import datetime
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request

NO_GUIDE = (
    "There is no guide. Kotoba is a statically typed Lisp with a syntax close to Clojure. "
    "A program defines a function main without parameters, and amu run prints what main "
    "returns after the program ends."
)

SYSTEM = (
    "You write programs in Kotoba, a Lisp that you do not know yet. Everything you need is in this guide:\n\n"
    "<guide>\n%s\n</guide>\n\n"
    "Reply with exactly one complete Kotoba source file in one fenced code block and nothing else. "
    "It is checked with `amu check FILE.kotoba` and run with `amu run FILE.kotoba`. "
    "Print only what the task asks for. main must return 0."
)

ERR_CODE_RE = re.compile(r"\b(E(?:[0-9]{4}|ABI|INPUT|TIME|SYS|IO))\b")
HINT_RE = re.compile(
    r"(?:did you mean|write \(|write only |write a |use `|for (?:text|a |one |the |every |whole )|"
    r"inside #\(|is the name of a value here|outside of the other functions|expected \[:|"
    r"expected [A-Z]|needs at least one value|default has the type|is not defined|"
    r"add \(defn main|must take 0 arguments|must return :i64|items must be text|"
    r"one letter is|a fn cannot call itself|give the whole value|Read them by name|"
    r"there is one bracket too many|there is no quoting|its closing bracket is missing|"
    r"\( needs \), \[ needs \]|to repeat n times|a fn has no name|sort takes one vector)",
    re.I,
)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def run_cmd(cmd, timeout=60):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        return 124, "", f"stopped after {timeout} s"


def redact(text, tmpdir):
    if not text:
        return ""
    return text.replace(tmpdir + "/", "<TMP>/").replace(tmpdir, "<TMP>")


def extract_code(reply):
    blocks = re.findall(r"```[a-zA-Z0-9_-]*\n(.*?)```", reply, re.S)
    return max(blocks, key=len) if blocks else reply


def judge(amu, path, expected, tmpdir):
    chk_rc, chk_out, chk_err = run_cmd([amu, "check", path])
    chk_combined = redact(chk_out + chk_err, tmpdir)
    if chk_rc != 0:
        codes = ERR_CODE_RE.findall(chk_combined)
        first_line = next((ln.strip() for ln in chk_combined.splitlines() if ln.strip()), "")
        has_hint = bool(HINT_RE.search(chk_combined))
        return {
            "compiles": False,
            "correct": False,
            "check_rc": chk_rc,
            "run_rc": None,
            "error_code": codes[0] if codes else "UNKNOWN",
            "error_codes": list(dict.fromkeys(codes)),
            "has_hint": has_hint,
            "first_error_line": first_line[:300],
            "diagnostic": chk_combined[:1000],
            "stdout": "",
            "stderr": "",
            "feedback": "amu check failed:\n" + chk_combined[:900],
        }
    run_rc, run_out, run_err = run_cmd([amu, "run", path])
    run_err_r = redact(run_err, tmpdir)
    # Match bench/agent-guide/run.py strictly: expected + "0\n"
    correct = (run_rc == 0) and (run_out == expected + "0\n")
    codes = ERR_CODE_RE.findall(run_err_r) if run_rc != 0 else []
    has_hint = bool(HINT_RE.search(run_err_r)) if run_rc != 0 else False
    return {
        "compiles": True,
        "correct": correct,
        "check_rc": chk_rc,
        "run_rc": run_rc,
        "error_code": (codes[0] if codes else f"RUN_EXIT_{run_rc}") if run_rc != 0 else (None if correct else "WRONG_OUTPUT"),
        "error_codes": list(dict.fromkeys(codes)),
        "has_hint": has_hint,
        "first_error_line": (next((ln.strip() for ln in run_err_r.splitlines() if ln.strip()), "")[:300] if run_rc != 0 else ""),
        "diagnostic": run_err_r[:600] if run_rc != 0 else "",
        "stdout": run_out[:400],
        "stderr": run_err_r[:400],
        "feedback": (
            "It compiles. Running it printed:\n%s%s\nExpected exactly:\n%s"
            "(followed by the line 0, which is main's result)."
            % (run_out[:800], run_err_r[:400], expected)
        ),
    }


def ask(endpoint, model, messages, temperature, max_tokens, reasoning):
    body = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if reasoning:
        body["reasoning_effort"] = reasoning
    headers = {"Content-Type": "application/json"}
    req = urllib.request.Request(
        endpoint.rstrip("/") + "/chat/completions",
        json.dumps(body).encode("utf-8"),
        headers,
    )
    with urllib.request.urlopen(req, timeout=300) as resp:
        data = json.load(resp)
    return data["choices"][0]["message"].get("content") or "", data.get("usage") or {}


def run_one(args, task, sample, tmpdir):
    messages = [
        {"role": "system", "content": SYSTEM % NO_GUIDE},
        {"role": "user", "content": task["prompt"]},
    ]
    attempts = []
    for attempt in range(1, args.tries + 1):
        reply, usage = ask(
            args.endpoint, args.model, messages,
            args.temperature, args.max_tokens, args.reasoning,
        )
        code = extract_code(reply)
        path = os.path.join(tmpdir, f"{task['id']}-{sample}-{attempt}.kotoba")
        with open(path, "w", encoding="utf-8") as f:
            f.write(code)
        res = judge(args.amu, path, task["out"], tmpdir)
        code_sha = hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]
        attempts.append({
            "attempt": attempt,
            "compiles": res["compiles"],
            "correct": res["correct"],
            "check_rc": res["check_rc"],
            "run_rc": res["run_rc"],
            "error_code": res["error_code"],
            "error_codes": res["error_codes"],
            "has_hint": res["has_hint"],
            "first_error_line": res["first_error_line"],
            "stdout": res["stdout"],
            "stderr": res["stderr"],
            "code_sha256_16": code_sha,
            "code": code[:2000],
            "completion_tokens": usage.get("completion_tokens"),
            "prompt_tokens": usage.get("prompt_tokens"),
        })
        if res["correct"]:
            break
        messages += [
            {"role": "assistant", "content": reply},
            {"role": "user", "content": res["feedback"] + "\nFix the program. Reply with the whole file again."},
        ]
    return {
        "task": task["id"],
        "category": task["category"],
        "sample": sample,
        "attempts": attempts,
    }


def summarize(results, tries):
    first = [r["attempts"][0] for r in results]
    total = len(results)
    err_counts = collections.Counter()
    first_hint_shown = 0
    first_hint_helped_compile = 0
    first_hint_helped_correct = 0
    first_nohint_failed = 0
    first_nohint_helped_compile = 0
    first_nohint_helped_correct = 0

    for r in results:
        a0 = r["attempts"][0]
        if not a0["compiles"]:
            err_counts[a0["error_code"]] += 1
            later_compiles = any(a["compiles"] for a in r["attempts"][1:])
            later_correct = any(a["correct"] for a in r["attempts"][1:])
            if a0["has_hint"]:
                first_hint_shown += 1
                if later_compiles:
                    first_hint_helped_compile += 1
                if later_correct:
                    first_hint_helped_correct += 1
            else:
                first_nohint_failed += 1
                if later_compiles:
                    first_nohint_helped_compile += 1
                if later_correct:
                    first_nohint_helped_correct += 1
        elif not a0["correct"]:
            err_counts[a0["error_code"]] += 1

    return {
        "total_runs": total,
        "compiles_first": sum(1 for a in first if a["compiles"]),
        "correct_first": sum(1 for a in first if a["correct"]),
        f"compiles_within_{tries}": sum(1 for r in results if any(a["compiles"] for a in r["attempts"])),
        f"correct_within_{tries}": sum(1 for r in results if r["attempts"][-1]["correct"]),
        "first_try_errors": dict(err_counts.most_common()),
        "hint_followup_from_first_compile_fail": {
            "with_hint_total": first_hint_shown,
            "with_hint_later_compiles": first_hint_helped_compile,
            "with_hint_later_correct": first_hint_helped_correct,
            "without_hint_total": first_nohint_failed,
            "without_hint_later_compiles": first_nohint_helped_compile,
            "without_hint_later_correct": first_nohint_helped_correct,
        },
    }


def score_existing(amu, tasks_path, raw_json_path, programs_json_path=None):
    tasks = {t["id"]: t for t in json.load(open(tasks_path, encoding="utf-8"))}
    data = json.load(open(raw_json_path, encoding="utf-8"))
    programs = json.load(open(programs_json_path, encoding="utf-8")) if programs_json_path else None
    tmpdir = tempfile.mkdtemp(prefix="kotoba-1076-score-")
    try:
        mismatches = []
        total = 0
        comp_first = 0
        corr_first = 0
        corr_any = 0
        for r in data["results"]:
            total += 1
            task = tasks[r["task"]]
            any_ok = False
            for idx, a in enumerate(r["attempts"]):
                key = f"{r['task']}-{r['sample']}-{a['attempt']}"
                code = a["code"] if "code" in a else programs[key]
                p = os.path.join(tmpdir, f"{key}.kotoba")
                with open(p, "w", encoding="utf-8") as f:
                    f.write(code)
                j = judge(amu, p, task["out"], tmpdir)
                if idx == 0:
                    comp_first += int(j["compiles"])
                    corr_first += int(j["correct"])
                if j["correct"]:
                    any_ok = True
                if (j["compiles"], j["correct"], j["error_code"]) != (a["compiles"], a["correct"], a["error_code"]):
                    mismatches.append({
                        "task": r["task"],
                        "sample": r["sample"],
                        "attempt": a["attempt"],
                        "orig": [a["compiles"], a["correct"], a["error_code"]],
                        "here": [j["compiles"], j["correct"], j["error_code"], j["first_error_line"]],
                    })
            corr_any += int(any_ok)
        _, ver, _ = run_cmd([amu, "--version"])
        return {
            "amu_version": ver.strip(),
            "amu_sha256": sha256_file(amu),
            "platform": f"{platform.system()} {platform.machine()}",
            "total_runs": total,
            "compiles_first": comp_first,
            "correct_first": corr_first,
            "correct_within_tries": corr_any,
            "mismatches_vs_primary": mismatches,
        }
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--tasks", required=True)
    p.add_argument("--amu", default="bin/amu")
    p.add_argument("--endpoint", default="http://127.0.0.1:18236/v1")
    p.add_argument("--model", default="qwen4-35b-a3b")
    p.add_argument("--samples", type=int, default=3)
    p.add_argument("--tries", type=int, default=3)
    p.add_argument("--temperature", type=float, default=0.4)
    p.add_argument("--max-tokens", type=int, default=1536)
    p.add_argument("--reasoning", default="none")
    p.add_argument("--workers", type=int, default=6)
    p.add_argument("--out-json", required=True)
    p.add_argument("--score-raw", help="Re-score an existing raw JSON with --amu instead of calling the LLM")
    p.add_argument("--programs-json", help="Separate programs JSON when raw JSON omits inline code")
    args = p.parse_args()

    if args.score_raw:
        out = score_existing(args.amu, args.tasks, args.score_raw, args.programs_json)
        with open(args.out_json, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=2)
            f.write("\n")
        print(json.dumps({k: v for k, v in out.items() if k != "mismatches_vs_primary"}, indent=2))
        print("mismatches:", len(out["mismatches_vs_primary"]))
        return 0

    tasks = json.load(open(args.tasks, encoding="utf-8"))
    _, amu_ver, _ = run_cmd([args.amu, "--version"])
    _, git_head, _ = run_cmd(["git", "rev-parse", "HEAD"])
    tmpdir = tempfile.mkdtemp(prefix="kotoba-1076-bench-")
    started = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        jobs = [(t, s) for t in tasks for s in range(args.samples)]
        with concurrent.futures.ThreadPoolExecutor(args.workers) as pool:
            results = list(pool.map(lambda j: run_one(args, j[0], j[1], tmpdir), jobs))
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)
    finished = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    summary = summarize(results, args.tries)
    payload = {
        "meta": {
            "started_utc": started,
            "finished_utc": finished,
            "git_head": git_head.strip(),
            "amu_version": amu_ver.strip(),
            "amu_sha256": sha256_file(args.amu),
            "platform": f"{platform.system()} {platform.machine()} {platform.release()}",
            "endpoint": args.endpoint,
            "model": args.model,
            "reasoning_effort": args.reasoning,
            "temperature": args.temperature,
            "max_tokens": args.max_tokens,
            "samples": args.samples,
            "tries": args.tries,
            "guide": "no-guide (bench/agent-guide/guides/no-guide.md)",
            "tasks_sha256": sha256_file(args.tasks),
            "task_count": len(tasks),
        },
        "summary": summary,
        "results": results,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out_json)), exist_ok=True)
    with open(args.out_json, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
        f.write("\n")
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
