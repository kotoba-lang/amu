// The wasm32 column of the seed target matrix (KOTOBA-1045, gap node amu-s2-wasm32-matrix, ADR 0414).
//
// The 19 release-CLI Embench kernels (bench/embench/release-cli-suite/manifest.json) are compiled with
// --target wasm32-wasi and run under a WASI host with no preopen and no arguments beyond the program name. For
// each kernel:
//   * the module imports only the 10 wasi_snapshot_preview1 functions of ADR 0414 and exports memory and _start;
//   * it exits 0 and prints one structured report whose :result is the manifest's expectedOutput;
//   * the same source compiled natively gives the same answer:
//       aarch64-macos  bin/amu compile + run: stdout is the expected result;
//       x86_64-linux   bin/amu-linux-x86_64 --target x86_64-linux --format static, run with KEXE_STRUCTURED_REPORT=1:
//                      its whole report line, fuel included, is byte-identical to the wasm32 report line.
// The module's sha256 is printed per kernel, so the two hosts' compilers can be compared (equal on 2026-12-18).
//
// Hosts:
//   aarch64-macos  compiler AMU_WASM_COMPILER (default seed/bootstrap/aarch64-macos/amu-full-root.macho, FD3-scoped);
//                  wasm runs under wasmtime
//   x86_64-linux   compiler bin/x86_64-linux/amu; wasm runs under node:wasi in a child process (a test host only),
//                  node 24 or later: node 22.23.1 crashed (SIGSEGV) on about 1% of runs of valid modules on gad, while
//                  node 24 and wasmtime ran the same bytes without a failure (docs/qualification/kotoba1045-s2-wasm32-matrix-20261218.json)
// Elsewhere the cases are skipped. AMU_WASM_MATRIX_RECEIPT=FILE writes the observations as JSON.
//   node --no-warnings --test scripts/seed/wasm32-matrix.test.mts
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, openSync, closeSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const host = process.platform === "darwin" && process.arch === "arm64" ? "mac"
  : process.platform === "linux" && process.arch === "x64" ? "linux" : "none";
const compiler = process.env.AMU_WASM_COMPILER ?? join(root, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
const linuxAmu = join(root, "bin/x86_64-linux/amu");
const linuxNative = join(root, "bin/amu-linux-x86_64");
const macCli = join(root, "bin/amu");
const hasWasmtime = host === "mac" && spawnSync("wasmtime", ["--version"]).status === 0;
const skip = host === "mac" ? (hasWasmtime ? false : "needs wasmtime on the Mac")
  : host === "linux" ? (!existsSync(linuxAmu) || !existsSync(linuxNative) ? "needs bin/x86_64-linux/amu"
    : Number(process.versions.node.split(".")[0]) < 24 ? "node:wasi needs node 24 or later" : false)
  : "needs aarch64-macos or x86_64-linux";

const suite = join(root, "bench/embench/release-cli-suite");
type Kernel = { id: string; kotobaFile: string; expectedOutput: string };
const kernels: Kernel[] = JSON.parse(readFileSync(join(suite, "manifest.json"), "utf8")).kernels;
const WASI_IMPORTS = ["fd_write", "fd_read", "fd_pread", "path_open", "fd_close", "args_sizes_get", "args_get",
  "clock_time_get", "proc_exit", "fd_filestat_get"];
const REPORT = /^\{:status :ok :result (-?\d+) :fuel \{:initial \d+ :remaining \d+ :metered (?:true|false)\}\}$/;

function run(cmd: string, args: string[], cwd: string, opts: { fd3?: boolean; env?: Record<string, string>; input?: string } = {}) {
  const fd = opts.fd3 ? openSync(cwd, "r") : -1;
  try {
    const stdio: any = opts.fd3 ? ["ignore", "pipe", "pipe", fd] : [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"];
    return spawnSync(cmd, args, { cwd, stdio, input: opts.input, encoding: "utf8", timeout: 600_000,
      env: { ...process.env, ...(opts.env ?? {}) } });
  } finally {
    if (fd >= 0) closeSync(fd);
  }
}

// node:wasi in a child, so the guest's fd 1 is a pipe this process reads
const NODE_WASI_RUNNER = `const { WASI } = require("node:wasi"); const fs = require("node:fs");
const w = new WASI({ version: "preview1", args: [process.argv[2]], env: {}, returnOnExit: true });
WebAssembly.instantiate(fs.readFileSync(process.argv[1]), w.getImportObject())
  .then(({ instance }) => { process.exitCode = w.start(instance); });`;

function wasmImports(bytes: Buffer) {
  // the import section (id 2): [module, field] pairs; exports (id 7): names
  const imports: string[][] = []; const exports: string[] = [];
  let p = 8;
  const leb = () => { let r = 0, s = 0, b; do { b = bytes[p++]; r |= (b & 0x7f) << s; s += 7; } while (b & 0x80); return r >>> 0; };
  const name = () => { const n = leb(); const s = bytes.subarray(p, p + n).toString("utf8"); p += n; return s; };
  while (p < bytes.length) {
    const id = bytes[p++]; const size = leb(); const end = p + size;
    if (id === 2) {
      for (let n = leb(); n > 0; n--) {
        const m = name(), f = name(), kind = bytes[p++];
        imports.push([m, f]);
        if (kind === 0) leb(); else throw new Error(`non-function import ${m}.${f}`);
      }
    } else if (id === 7) {
      for (let n = leb(); n > 0; n--) { exports.push(name()); p++; leb(); }
    }
    p = end;
  }
  return { imports, exports };
}

type Row = { id: string; expected: string; wasmSha256: string; wasmBytes: number; wasmReport: string;
  wasmHost: string; nativeHost: string; native: string; reportsEqual?: boolean };
const rows: Row[] = [];
const work = mkdtempSync(join(tmpdir(), "amu-wasm32-matrix-"));
after(() => {
  if (process.env.AMU_WASM_MATRIX_RECEIPT && rows.length === kernels.length) {
    writeFileSync(process.env.AMU_WASM_MATRIX_RECEIPT, JSON.stringify({ host, kernels: rows }, null, 1) + "\n");
  }
  rmSync(work, { recursive: true, force: true });
});

describe("wasm32-wasi column of the target matrix: 19 Embench kernels", { skip }, () => {
  it("lists 19 kernels", () => assert.equal(kernels.length, 19));
  for (const k of kernels) {
    it(`${k.id}: wasm32-wasi report equals the native result${host === "linux" ? " and report" : ""}`, () => {
      const name = k.id.replace(/-/g, "_");
      const dir = mkdtempSync(join(work, `${name}-`));
      copyFileSync(join(suite, k.kotobaFile), join(dir, `${name}.kotoba`));
      const c = host === "mac"
        ? run(compiler, ["compile", `${name}.kotoba`, "--target", "wasm32-wasi", "--output", `${name}.wasm`], dir, { fd3: true })
        : run(linuxAmu, ["compile", join(dir, `${name}.kotoba`), "--target", "wasm32-wasi", "--output", join(dir, `${name}.wasm`)], dir,
          { env: { KEXE_CAP_RESOURCES_35: dir } });
      assert.equal(c.status, 0, `${k.id} wasm32-wasi compile: ${c.stdout}${c.stderr}`);
      const bytes = readFileSync(join(dir, `${name}.wasm`));
      const { imports, exports } = wasmImports(bytes);
      for (const [m, f] of imports) {
        assert.equal(m, "wasi_snapshot_preview1", `${k.id} imports ${m}.${f}`);
        assert.ok(WASI_IMPORTS.includes(f), `${k.id} imports ${m}.${f}`);
      }
      assert.deepEqual([...exports].sort(), ["_start", "memory"]);
      const r = host === "mac"
        ? run("wasmtime", ["run", join(dir, `${name}.wasm`)], dir)
        : run(process.execPath, ["--no-warnings", "-e", NODE_WASI_RUNNER, join(dir, `${name}.wasm`), name], dir);
      assert.equal(r.status, 0, `${k.id} wasm run: ${r.stdout}${r.stderr}`);
      const report = r.stdout.trim();
      const m = REPORT.exec(report);
      assert.ok(m, `${k.id} report: ${JSON.stringify(report)}`);
      assert.equal(m[1], k.expectedOutput);
      const row: Row = { id: k.id, expected: k.expectedOutput, wasmSha256: createHash("sha256").update(bytes).digest("hex"),
        wasmBytes: bytes.length, wasmReport: report, wasmHost: host === "mac" ? "wasmtime" : "node:wasi",
        nativeHost: host === "mac" ? "aarch64-macos bin/amu" : "x86_64-linux bin/amu-linux-x86_64 --format static", native: "" };
      if (host === "mac") {
        const nc = run(macCli, ["compile", join(dir, `${name}.kotoba`), "-o", join(dir, `${name}.native`)], dir);
        assert.equal(nc.status, 0, `${k.id} native compile: ${nc.stdout}${nc.stderr}`);
        const nr = run(join(dir, `${name}.native`), [], dir);
        assert.equal(nr.status, 0, `${k.id} native run: ${nr.stderr}`);
        row.native = nr.stdout.trim();
        assert.equal(row.native, k.expectedOutput);
      } else {
        const elf = join(dir, `${name}.elf`);
        const nc = run(linuxNative, ["compile", join(dir, `${name}.kotoba`), "--target", "x86_64-linux", "--output", elf, "--format", "static"],
          dir, { env: { KEXE_CAP_RESOURCES_35: dir, KEXE_ALLOW: "35,37,38,39" } });
        assert.equal(nc.status, 0, `${k.id} native compile: ${nc.stdout}${nc.stderr}`);
        chmodSync(elf, 0o755);
        const nr = run(elf, [], dir, { env: { KEXE_STRUCTURED_REPORT: "1" } });
        assert.equal(nr.status, 0, `${k.id} native run: ${nr.stderr}`);
        row.native = nr.stdout.trim();
        row.reportsEqual = row.native === report;
        assert.equal(row.native, report, `${k.id}: the native report differs from the wasm32 report`);
      }
      rows.push(row);
    });
  }
});
