// Floating-point SIR on the wasm32 emitters (seed/81): every float BOP, CC and UOP, over a grid of edge values,
// compiled once natively (the reference) and once for wasm32, must give the same results. Each program folds its
// case results into one FNV-1a hash (a NaN result counts as NaN: Wasm does not fix a NaN's payload), and main
// returns its low 31 bits. f -> i64 outside [-2^63, 2^63) must trap on both.
//
// Hosts:
//   aarch64-macos  reference `bin/amu run`; wasm32 and wasm32-browser from AMU_WASM_COMPILER (default
//                  seed/bootstrap/aarch64-macos/amu-full-root.macho, FD3-scoped); runs under wasmtime
//   x86_64-linux   reference: bin/x86_64-linux/amu --target x86_64-linux (main's i64 on stdout, 8 bytes LE);
//                  wasm32 from the same entry; runs in this process's WebAssembly (the Awai CI image, gad)
// Elsewhere the cases are skipped.
//   node --test scripts/seed/wasm32-float.test.mts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, openSync, closeSync, writeFileSync, rmSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const host = process.platform === "darwin" && process.arch === "arm64" ? "mac"
  : process.platform === "linux" && process.arch === "x64" ? "linux" : "none";
const compiler = process.env.AMU_WASM_COMPILER ?? join(root, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const macNative = process.env.AMU_NATIVE ?? join(root, "bin/amu");
const linuxAmu = join(root, "bin/x86_64-linux/amu");
const hasWasmtime = spawnSync("wasmtime", ["--version"]).status === 0;
const skip = host === "mac" ? (hasWasmtime ? false : "needs wasmtime on the Mac")
  : host === "linux" ? (existsSync(linuxAmu) ? false : "needs bin/x86_64-linux/amu") : "needs aarch64-macos or x86_64-linux";

// f64 operands: zeros, ones, fractions, extremes, infinities, NaN, subnormals, the i64 saturation edges
export const F64 = [
  "0.0", "(f64-neg 0.0)", "1.0", "-1.0", "1.5", "-2.5", "0.1", "3.0", "1e308", "-1e308",
  "(__r6-as :f64 9218868437227405312)", "(__r6-as :f64 -4503599627370496)", "(__r6-as :f64 9221120237041090560)",
  "(__r6-as :f64 1)", "9.2233720368547758e18", "-9.2233720368547758e18", "1e19", "3.4028234663852886e38", "1e-40",
];
// f32 operands are the same values rounded once (f64-to-f32-rounded)
const F32 = F64.map((x) => `(f64-to-f32-rounded ${x})`);
// f -> i64 traps natively on NaN, +-Inf and |x| >= 2^63 (ADR 0398, JUN-846); these operands are checked apart
export const TRAPS = ["1e308", "-1e308", "(__r6-as :f64 9218868437227405312)", "(__r6-as :f64 -4503599627370496)",
  "(__r6-as :f64 9221120237041090560)", "9.2233720368547758e18", "1e19", "3.4028234663852886e38"];
const inRange = (V: string[], F: (x: string) => string) => V.filter((x) => !TRAPS.some((t) => F(t) === x));
export const I64 = ["0", "1", "-1", "7", "16777217", "9007199254740993", "9223372036854775807", "-9223372036854775808"];

const bin = ["add", "sub", "mul", "div", "min", "max"];
const cmp = ["eq", "lt", "le", "gt", "ge", "unordered"];
const un = ["neg", "abs", "sqrt"];

type Case = { op: string; terms: string[]; result: "f64" | "f32" | "i64" | "bool" };
export function cases(): Case[] {
  const out: Case[] = [];
  for (const [w, V] of [["f64", F64], ["f32", F32]] as const) {
    for (const o of bin) out.push({ op: `${w}-${o}`, result: w, terms: V.flatMap((a) => V.map((b) => `(${w}-${o} ${a} ${b})`)) });
    for (const o of cmp) out.push({ op: `${w}-${o}`, result: "bool", terms: V.flatMap((a) => V.map((b) => `(${w}-${o} ${a} ${b})`)) });
    for (const o of un) out.push({ op: `${w}-${o}`, result: w, terms: V.map((a) => `(${w}-${o} ${a})`) });
  }
  out.push({ op: "f64-to-i64-truncating", result: "i64", terms: inRange(F64, (x) => x).map((a) => `(f64-to-i64-truncating ${a})`) });
  out.push({ op: "f32-to-i64-truncating", result: "i64", terms: inRange(F32, (x) => `(f64-to-f32-rounded ${x})`).map((a) => `(f32-to-i64-truncating ${a})`) });
  out.push({ op: "f64-to-f32-rounded", result: "f32", terms: F64.map((a) => `(f64-to-f32-rounded ${a})`) });
  out.push({ op: "f32-to-f64-exact", result: "f64", terms: F32.map((a) => `(f32-to-f64-exact ${a})`) });
  out.push({ op: "i64-to-f64-rounded", result: "f64", terms: I64.map((a) => `(i64-to-f64-rounded ${a})`) });
  out.push({ op: "i64-to-f32-rounded", result: "f32", terms: I64.map((a) => `(i64-to-f32-rounded ${a})`) });
  return out;
}

const word = (c: Case) =>
  c.result === "f64" ? "(defn- w [x :f64] :i64 (if (f64-unordered x x) 1 (__r6-as :i64 x)))"
  : c.result === "f32" ? "(defn- w [x :f32] :i64 (if (f32-unordered x x) 1 (__r6-as :i64 x)))"
  : c.result === "bool" ? "(defn- w [x :bool] :i64 (if x 3 5))"
  : "(defn- w [x :i64] :i64 x)";

// one source per op: h <- (h xor w(term)) * FNV prime over the terms, in rows of at most 24 terms (one private
// function each, so no function has more than 256 locals); main chains the rows and returns the low 31 bits,
// so every route prints it alike
export function source(c: Case): string {
  const rows: string[][] = [];
  for (let i = 0; i < c.terms.length; i += 24) rows.push(c.terms.slice(i, i + 24));
  const fns = rows.map((r, k) => {
    const folds = r.map((t, i) => `        h${i + 1} (* (bit-xor h${i} (w ${t})) 1099511628211)`).join("\n");
    return `(defn- r${k} [h0 :i64] :i64\n  (let [${folds.trimStart()}]\n    h${r.length}))`;
  });
  const chain = rows.reduce((acc, _r, k) => `(r${k} ${acc})`, "-3750763034362895579");
  return `(ns fcase (:export [main]))\n${word(c)}\n${fns.join("\n")}\n(defn main [] :i64 (bit-and ${chain} 2147483647))\n`;
}

function run(cmd: string, args: string[], cwd: string, opts: { fd3?: boolean; env?: Record<string, string> } = {}) {
  const fd = opts.fd3 ? openSync(cwd, "r") : -1;
  try {
    const stdio: any = opts.fd3 ? ["ignore", "pipe", "pipe", fd] : ["ignore", "pipe", "pipe"];
    return spawnSync(cmd, args, { cwd, stdio, encoding: "buffer", timeout: 120_000, env: { ...process.env, ...(opts.env ?? {}) } });
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}
const text = (b: Buffer | null) => (b ?? Buffer.alloc(0)).toString("utf8").trim();
const linuxEnv = (dir: string) => ({ KEXE_CAP_RESOURCES_35: dir });

// the native reference: { status, value } with value main's i64 in decimal (status 133 is the SIR trap)
function reference(dir: string, name: string): { status: number; value: string } {
  if (host === "mac") {
    const r = run(macNative, ["run", join(dir, `${name}.kotoba`)], dir);
    return { status: r.status ?? -1, value: text(r.stdout) };
  }
  const c = run(linuxAmu, ["compile", join(dir, `${name}.kotoba`), "--target", "x86_64-linux", "--output", join(dir, `${name}.elf`)], dir, { env: linuxEnv(dir) });
  assert.equal(c.status, 0, text(c.stderr));
  chmodSync(join(dir, `${name}.elf`), 0o755);
  const r = run(join(dir, `${name}.elf`), [], dir);
  const out = r.stdout ?? Buffer.alloc(0);
  return { status: r.status ?? (r.signal ? 128 + 5 : -1), value: out.length === 8 ? out.readBigInt64LE(0).toString() : "" };
}

function compileWasm(dir: string, name: string, target: "wasm32" | "wasm32-browser", out: string) {
  const r = host === "mac"
    ? run(compiler, ["compile", `${name}.kotoba`, "--target", target, "--output", out], dir, { fd3: true })
    : run(linuxAmu, ["compile", join(dir, `${name}.kotoba`), "--target", target, "--output", join(dir, out)], dir, { env: linuxEnv(dir) });
  assert.equal(r.status, 0, text(r.stderr));
}

// runs the standalone module's main: { trapped, value }
async function runWasm(dir: string, file: string): Promise<{ trapped: boolean; value: string }> {
  if (host === "mac") {
    const r = run("wasmtime", ["run", "--invoke", "main", file], dir);
    return r.status === 0 ? { trapped: false, value: text(r.stdout) } : { trapped: /unreachable/.test(text(r.stderr)), value: "" };
  }
  const { instance } = await WebAssembly.instantiate(readFileSync(join(dir, file)));
  try {
    return { trapped: false, value: String((instance.exports.main as () => bigint)()) };
  } catch (e) {
    return { trapped: e instanceof WebAssembly.RuntimeError && /unreachable/.test(String(e)), value: "" };
  }
}

describe("wasm32 floating-point SIR equals the native build", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amu-wasm32-float-"));
  for (const c of cases()) {
    it(c.op, async () => {
      const name = c.op.replace(/[^a-z0-9]/g, "_");
      writeFileSync(join(dir, `${name}.kotoba`), source(c));
      const ref = reference(dir, name);
      assert.equal(ref.status, 0, `native exit ${ref.status}`);
      compileWasm(dir, name, "wasm32", `${name}.wasm`);
      const got = await runWasm(dir, `${name}.wasm`);
      assert.equal(got.trapped, false);
      assert.equal(got.value, ref.value, `${c.op}: wasm32 ${got.value} native ${ref.value}`);
      if (host === "mac") {
        compileWasm(dir, name, "wasm32-browser", `${name}-b.wasm`);
        assert.ok(WebAssembly.validate(readFileSync(join(dir, `${name}-b.wasm`))), "wasm32-browser module validates");
      }
    });
  }
  it("cleans up", () => rmSync(dir, { recursive: true, force: true }));
});

describe("f -> i64 outside [-2^63, 2^63) traps on both", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amu-wasm32-f2i-"));
  for (const [w, F] of [["f64", (x: string) => x], ["f32", (x: string) => `(f64-to-f32-rounded ${x})`]] as const) {
    for (const [k, x] of TRAPS.entries()) {
      it(`${w}-to-i64-truncating ${x}`, async (t) => {
        const name = `t_${w}_${k}`;
        writeFileSync(join(dir, `${name}.kotoba`), `(ns t (:export [main]))\n(defn main [] :i64 (${w}-to-i64-truncating ${F(x)}))\n`);
        const ref = reference(dir, name);
        // Known divergence, not this emitter's: the x86_64-linux static route (seed/70) still saturates f64 -> i64
        // (cvttsd2si), where aarch64 traps (JUN-846). The wasm32 route follows the aarch64 reference.
        if (host === "linux" && w === "f64") t.diagnostic(`x86_64-linux native f64 -> i64 gave ${ref.value} (status ${ref.status})`);
        else assert.notEqual(ref.status, 0, "the native build traps");
        compileWasm(dir, name, "wasm32", `${name}.wasm`);
        assert.equal((await runWasm(dir, `${name}.wasm`)).trapped, true, "the wasm32 build traps");
      });
    }
  }
  it("cleans up", () => rmSync(dir, { recursive: true, force: true }));
});

describe("a broken lowering is caught", { skip }, () => {
  it("swapping f64-lt for f64-gt changes the hash", () => {
    const c = cases().find((x) => x.op === "f64-lt")!;
    const m = { ...c, terms: c.terms.map((t) => t.replace("(f64-lt ", "(f64-gt ")) };
    const dir = mkdtempSync(join(tmpdir(), "amu-wasm32-float-m-"));
    try {
      writeFileSync(join(dir, "a.kotoba"), source(c));
      writeFileSync(join(dir, "b.kotoba"), source(m));
      assert.notEqual(reference(dir, "a").value, reference(dir, "b").value);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
