// --target wasm32-wasi (seed/81 + seed/82 xw-rt-head-w, ADR 0414): the runtime over wasi_snapshot_preview1.
// Each probe is compiled for wasm32-wasi and run under a WASI host with one preopened directory:
//   entry     the entry ABI: argument 0 names a file under the preopen, its bytes go to :io/write, main = its length
//   plat      the kxrt-w- platform API: state page, open by raw path, size, a ranged pread (6 bytes at offset 7),
//             write, argc / argv, the monotonic clock, and a refused open of a missing file
//   escape    entry with ../in.txt: outside the preopen, refused by the host (trap report, exit 120)
//   trap      a guest trap (quot by 0): the native trap line and report, exit 120
// and the platform API is checked at compile time: a guest call of any other runtime function (kxrt-wx-open, a
// kxrt-wasi- stub) is refused with E7101. The module imports exactly the 10 wasi_snapshot_preview1 functions and
// exports memory and _start.
//
// Hosts:
//   aarch64-macos  compiler AMU_WASM_COMPILER (default seed/bootstrap/aarch64-macos/amu-full-root.macho, FD3-scoped);
//                  runs under wasmtime (`--dir DIR::.`)
//   x86_64-linux   compiler bin/x86_64-linux/amu; runs under node:wasi in this process (the Awai CI image, gad), a
//                  test host only
// Elsewhere the cases are skipped.
//   node --test scripts/seed/wasm32-wasi.test.mts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, openSync, closeSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WASI } from "node:wasi";

const root = resolve(import.meta.dirname, "..", "..");
const host = process.platform === "darwin" && process.arch === "arm64" ? "mac"
  : process.platform === "linux" && process.arch === "x64" ? "linux" : "none";
const compiler = process.env.AMU_WASM_COMPILER ?? join(root, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const linuxAmu = join(root, "bin/x86_64-linux/amu");
const hasWasmtime = spawnSync("wasmtime", ["--version"]).status === 0;
const skip = host === "mac" ? (hasWasmtime ? false : "needs wasmtime on the Mac")
  : host === "linux" ? (existsSync(linuxAmu) ? false : "needs bin/x86_64-linux/amu") : "needs aarch64-macos or x86_64-linux";

const FILE = "kotoba 言葉 entry\n"; // 20 bytes; bytes 7..12 are the two kanji
export const PROBES: Record<string, string> = {
  entry: `(defn main [] :i64 (let [p (typed-cap-call :cli/args :string :string "0")
  s (typed-cap-call :fs/app-data :string :string p) w (typed-cap-call :io/write :string :string s)]
  (string-length s)))
`,
  plat: `(defn- put [p :i64 s :string] :i64
  (let [v (vector-i64-from-bytes (string-to-utf8 s)) n (vector-count v)]
    (loop [k 0] (if (= k n) n (let [z (kxrt-w-store8 (+ p k) (vector-at v k))] (recur (inc k)))))))
(defn main [] :i64
  (let [S (kxrt-w-state) n (put S "in.txt") fd (kxrt-w-open S n) sz (kxrt-w-size fd)
        b (kxrt-w-alloc 65536) r (kxrt-w-pread fd b 6 7) w (kxrt-w-write 1 b r) c (kxrt-w-close fd)
        t0 (kxrt-w-now-ns) ac (kxrt-w-argc) miss (kxrt-w-open S 3)]
    (+ (* 1000000 sz) (+ (* 10000 r) (+ (* 100 ac) (+ (* 10 (if (> t0 0) 1 0)) (if (< miss 0) 1 0)))))))
`,
  trap: `(defn- z [] :i64 0)
(defn main [] :i64 (quot 7 (z)))
`,
};
export const REFUSED: Record<string, string> = {
  "runtime-internal": "(defn main [] :i64 (kxrt-wx-open 0 0))\n",
  "wasi-stub": "(defn main [] :i64 (kxrt-wasi-fd_close 1))\n",
};
const WASI_IMPORTS = ["fd_write", "fd_read", "fd_pread", "path_open", "fd_close", "args_sizes_get", "args_get",
  "clock_time_get", "proc_exit", "fd_filestat_get"];

function run(cmd: string, args: string[], cwd: string, opts: { fd3?: boolean; env?: Record<string, string> } = {}) {
  const fd = opts.fd3 ? openSync(cwd, "r") : -1;
  try {
    const stdio: any = opts.fd3 ? ["ignore", "pipe", "pipe", fd] : ["ignore", "pipe", "pipe"];
    return spawnSync(cmd, args, { cwd, stdio, encoding: "buffer", timeout: 300_000, env: { ...process.env, ...(opts.env ?? {}) } });
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}
const text = (b: Buffer | null) => (b ?? Buffer.alloc(0)).toString("utf8");

function compile(dir: string, name: string) {
  return host === "mac"
    ? run(compiler, ["compile", `${name}.kotoba`, "--target", "wasm32-wasi", "--output", `${name}.wasm`], dir, { fd3: true })
    : run(linuxAmu, ["compile", join(dir, `${name}.kotoba`), "--target", "wasm32-wasi", "--output", join(dir, `${name}.wasm`)], dir,
      { env: { KEXE_CAP_RESOURCES_35: dir } });
}

// runs NAME.wasm with argv [NAME, ...args] and DIR/data preopened as "." : { status, out } (stdout + stderr)
function runWasi(dir: string, name: string, args: string[]): { status: number; out: string } {
  const data = join(dir, "data");
  if (host === "mac") {
    const r = run("wasmtime", ["run", "--dir", `${data}::.`, join(dir, `${name}.wasm`), ...args], dir);
    return { status: r.status ?? -1, out: text(r.stdout) + text(r.stderr) };
  }
  const o = join(dir, `${name}.out`);
  const fd = openSync(o, "w");
  try {
    const wasi = new WASI({ version: "preview1", args: [name, ...args], preopens: { ".": data }, stdout: fd, stderr: fd, returnOnExit: true });
    const mod = new WebAssembly.Module(readFileSync(join(dir, `${name}.wasm`)));
    const inst = new WebAssembly.Instance(mod, wasi.getImportObject() as WebAssembly.Imports);
    const status = wasi.start(inst);
    return { status, out: readFileSync(o, "utf8") };
  } finally {
    closeSync(fd);
  }
}
const result = (out: string) => out.match(/\{:status :ok :result (-?\d+) /)?.[1];

describe("wasm32-wasi (ADR 0414)", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amu-wasi-"));
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "data", "in.txt"), FILE);
  for (const [n, s] of Object.entries({ ...PROBES, ...REFUSED })) writeFileSync(join(dir, `${n}.kotoba`), s);
  const built: Record<string, boolean> = {};

  it("compiles each probe to a module importing only wasi_snapshot_preview1 and exporting memory and _start", () => {
    for (const n of Object.keys(PROBES)) {
      const r = compile(dir, n);
      assert.equal(r.status, 0, `${n}: ${text(r.stderr)}`);
      assert.match(text(r.stdout), /:target :wasm32-wasi/);
      const mod = new WebAssembly.Module(readFileSync(join(dir, `${n}.wasm`)));
      assert.deepEqual(WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}:${i.kind}`),
        WASI_IMPORTS.map((x) => `wasi_snapshot_preview1.${x}:function`));
      assert.deepEqual(WebAssembly.Module.exports(mod).map((e) => `${e.name}:${e.kind}`).sort(), ["_start:function", "memory:memory"]);
      built[n] = true;
    }
  });

  it("entry: argument 0 names a preopened file; its bytes reach stdout", () => {
    assert.ok(built.entry);
    const r = runWasi(dir, "entry", ["in.txt"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.startsWith(FILE), r.out);
    assert.equal(result(r.out), String(Buffer.byteLength(FILE)));
  });

  it("plat: the kxrt-w- API reads a byte range, writes it, and sees argv and the clock", () => {
    assert.ok(built.plat);
    const r = runWasi(dir, "plat", ["a1", "a2"]);
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.startsWith("言葉"), r.out);
    // size 20, 6 bytes read, argc 3 (the program and two arguments), the clock moved, the missing file refused
    assert.equal(result(r.out), String(20 * 1000000 + 6 * 10000 + 3 * 100 + 10 + 1));
  });

  it("escape: a path outside the preopen is refused by the host", () => {
    const r = runWasi(dir, "entry", ["../in.txt"]);
    assert.equal(r.status, 120, r.out);
    assert.match(r.out, /\{:status :trap :exit 120 /);
    assert.ok(!r.out.includes(FILE), r.out);
  });

  it("trap: a guest trap writes the native trap line and report", () => {
    assert.ok(built.trap);
    const r = runWasi(dir, "trap", []);
    assert.equal(r.status, 120, r.out);
    assert.match(r.out, /KEXE_TRAP \{:kind :signal :signal :SIGTRAP\}/);
  });

  it("refuses a guest call of a runtime function outside the kxrt-w- API (E7101)", () => {
    for (const n of Object.keys(REFUSED)) {
      const r = compile(dir, n);
      assert.equal(r.status, 1, `${n}: ${text(r.stdout)}${text(r.stderr)}`);
      assert.match(text(r.stderr), /E7101/);
      assert.ok(!existsSync(join(dir, `${n}.wasm`)), n);
    }
  });

  it("cleans up", () => rmSync(dir, { recursive: true, force: true }));
});
