// Issue #1988: wasm32-wasi compiler reuse on refinement retries (ck-hint-again?).
// Verifies that compiling programs that trigger 1 and 3 checker refinement retries
// (unannotated defrecord parameters) succeeds in the wasm32-wasi build of the
// compiler without hitting SIGILL, and emits bytes identical to the native compiler.
//
// Also verifies that exhausting KXRT-ITEMS reports :arena :vector-items-exhausted
// instead of a bare SIGILL trap.
//
//   node --test scripts/seed/wasm32-retry-reuse.test.mts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const host = process.platform === "linux" && process.arch === "x64" ? "linux" : "none";
const linuxAmu = process.env.AMU_NATIVE_COMPILER ?? join(root, "bin/x86_64-linux/amu");
const skip = host === "linux" && existsSync(linuxAmu) ? false : "needs x86_64-linux and bin/x86_64-linux/amu";

const OLD_OUT_WRITE_V = `(defn- out-write-v [V :vector-i64 path :string a :i64 n :i64] :i64
  (let [RF (if (> n out-wchunk) (out-rq-new path 1 out-wchunk) (vector-alloc 1))]
    (loop [i a tw 0]
      (let [e (if (< (+ i out-wchunk) (+ a n)) (+ i out-wchunk) (+ a n))
            m (- e i)
            d (+ (string-length path) 7)
            R (if (and (= tw 1) (= m out-wchunk)) RF (out-rq-new path tw m))
            z (out-rq-send (io-bput-words R V i e (- d i)) path tw d m)]
        (if (>= e (+ a n)) n (recur e 1))))))`;

const NEW_OUT_WRITE_V = `(defn- out-write-v [V :vector-i64 path :string a :i64 n :i64] :i64
  (let [h (io-out (string-concat "KOTOBA_PLAY_HEX_BEGIN:" (string-concat path (string-concat ":" (string-concat (mem-u2dec n) "\\n")))))
        w (io-write-hex V a n)
        e (io-out "KOTOBA_PLAY_HEX_END\\n")
        m (io-fs2-text 66 path "ok")]
    n))`;

export const RETRY_CASES: Record<string, string> = {
  "one-retry-point": `(ns tour (:export [main]))
(defrecord Point [x :i64 y :i64])
(defn- area [p] :i64 (* (:x p) (:y p)))
(defn main [] :i64 (area (->Point 6 7)))
`,
  "three-retries-multi-record": `(ns multi (:export [main]))
(defrecord Point [x :i64 y :i64])
(defrecord Pair [a :i64 b :i64])
(defrecord Box [w :i64 h :i64])
(defn- area [p] :i64 (* (:x p) (:y p)))
(defn- sum [q] :i64 (+ (:a q) (:b q)))
(defn- perim [b] :i64 (* 2 (+ (:w b) (:h b))))
(defn main [] :i64 (+ (area (->Point 6 7)) (+ (sum (->Pair 10 20)) (perim (->Box 3 4)))))
`,
};

const EXHAUST_SRC = `(ns ex (:export [main]))
(defn main [] :i64
  (let [a (vector-alloc 20000000) b (vector-alloc 20000000)]
    (+ (vector-count a) (vector-count b))))
`;

const FS2 = new Uint8Array([0, 70, 83, 50, 0]);
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function isFs2(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false;
  for (let i = 0; i < 5; i++) if (bytes[i] !== FS2[i]) return false;
  return true;
}

function runWasiFs2(wasmPath: string, args: string[], files: Record<string, string>) {
  const argv = ["amu", ...args].map((s) => enc.encode(s + "\0"));
  const vfs = new Map<string, Uint8Array>();
  for (const [k, v] of Object.entries(files)) vfs.set(k, enc.encode(v));
  const fds = new Map<number, Uint8Array>();
  let nextFd = 10;
  let exitCode = -1;
  let mem: WebAssembly.Memory;
  const outChunks: Uint8Array[] = [];
  const errChunks: Uint8Array[] = [];
  const u8 = () => new Uint8Array(mem.buffer);
  const dv = () => new DataView(mem.buffer);
  const imports = {
    wasi_snapshot_preview1: {
      fd_write(fd: number, iovs: number, iovsLen: number, nwritten: number) {
        let total = 0;
        const d = dv(), u = u8();
        for (let i = 0; i < iovsLen; i++) {
          const ptr = d.getUint32(iovs + i * 8, true);
          const len = d.getUint32(iovs + i * 8 + 4, true);
          const slice = u.slice(ptr, ptr + len);
          if (fd === 1) outChunks.push(slice);
          else if (fd === 2) errChunks.push(slice);
          total += len;
        }
        d.setUint32(nwritten, total, true);
        return 0;
      },
      fd_read() { return 8; },
      fd_pread(fd: number, iovs: number, iovsLen: number, offset: bigint, nread: number) {
        const entry = fds.get(fd);
        if (!entry) return 8;
        const d = dv(), u = u8(), off = Number(offset);
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          const ptr = d.getUint32(iovs + i * 8, true);
          const len = d.getUint32(iovs + i * 8 + 4, true);
          const n = Math.min(len, Math.max(0, entry.length - off - total));
          if (n > 0) u.set(entry.subarray(off + total, off + total + n), ptr);
          total += n;
        }
        d.setUint32(nread, total, true);
        return 0;
      },
      path_open(_dirfd: number, _df: number, p: number, n: number, _of: number, _rb: bigint, _ri: bigint, _ff: number, fdOut: number) {
        const raw = u8().slice(p, p + n);
        let data: Uint8Array;
        if (isFs2(raw)) {
          const op = raw[5];
          const nul = raw.indexOf(0, 6);
          const name = dec.decode(raw.subarray(6, nul >= 0 ? nul : raw.length));
          const tail = nul >= 0 ? raw.subarray(nul + 1) : new Uint8Array(0);
          if (op === 68) data = concatBytes([FS2, enc.encode(vfs.has(name) ? "1" : "0")]);
          else if (op === 65) data = concatBytes([FS2, vfs.get(name) || new Uint8Array(0)]);
          else if (op === 66) { vfs.set(name, tail); data = concatBytes([FS2, enc.encode(String(tail.length))]); }
          else return 28;
        } else {
          const name = dec.decode(raw);
          if (!vfs.has(name)) return 44;
          data = vfs.get(name)!;
        }
        const fd = nextFd++;
        fds.set(fd, data);
        dv().setUint32(fdOut, fd, true);
        return 0;
      },
      fd_close(fd: number) { fds.delete(fd); return 0; },
      args_sizes_get(cp: number, bp: number) {
        const d = dv();
        d.setUint32(cp, argv.length, true);
        d.setUint32(bp, argv.reduce((a, b) => a + b.length, 0), true);
        return 0;
      },
      args_get(ap: number, bp: number) {
        const d = dv(), u = u8();
        let off = bp;
        for (let i = 0; i < argv.length; i++) {
          d.setUint32(ap + i * 4, off, true);
          u.set(argv[i], off);
          off += argv[i].length;
        }
        return 0;
      },
      clock_time_get(_id: number, _p: bigint, out: number) {
        dv().setBigUint64(out, BigInt(Date.now()) * 1000000n, true);
        return 0;
      },
      proc_exit(code: number) { exitCode = code; throw { __exit: code }; },
      fd_filestat_get(fd: number, out: number) {
        const e = fds.get(fd);
        if (!e) return 8;
        dv().setBigUint64(out + 32, BigInt(e.length), true);
        return 0;
      },
    },
  };
  const mod = new WebAssembly.Module(readFileSync(wasmPath));
  const inst = new WebAssembly.Instance(mod, imports);
  mem = inst.exports.memory as WebAssembly.Memory;
  try { (inst.exports._start as () => void)(); } catch (e: any) { if (e?.__exit === undefined) throw e; }
  return {
    status: exitCode,
    stdout: dec.decode(concatBytes(outChunks)),
    stderr: dec.decode(concatBytes(errChunks)),
  };
}

describe("wasm32-wasi refinement retry reuse (#1988)", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amu-retry-"));
  const manifest = readFileSync(join(root, "seed/FULL-MANIFEST"), "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  const unity = manifest.map((rel) => readFileSync(join(root, rel), "utf8") + "\n").join("");
  assert.equal(unity.split(OLD_OUT_WRITE_V).length - 1, 1, "expected one out-write-v definition");
  const patchedUnity = join(dir, "unity-wasi.kotoba");
  writeFileSync(patchedUnity, unity.replace(OLD_OUT_WRITE_V, NEW_OUT_WRITE_V));
  const wasiCompiler = join(dir, "amu-wasi.wasm");

  it("compiles the wasm32-wasi compiler and handles 1 and 3 retries identically to native", () => {
    try {
      const env = { ...process.env, KEXE_CAP_RESOURCES_35: dir };
      const build = spawnSync(linuxAmu, ["compile", patchedUnity, "--target", "wasm32-wasi", "--output", wasiCompiler], { env, encoding: "utf8" });
      assert.equal(build.status, 0, build.stderr);

      for (const [name, src] of Object.entries(RETRY_CASES)) {
        const srcPath = join(dir, `${name}.kotoba`);
        const natOut = join(dir, `${name}-nat.wasm`);
        writeFileSync(srcPath, src);
        const nat = spawnSync(linuxAmu, ["compile", srcPath, "--target", "wasm32-browser", "--output", natOut], { env, encoding: "utf8" });
        assert.equal(nat.status, 0, `${name} native: ${nat.stderr}`);
        const natBytes = readFileSync(natOut);

        const wasi = runWasiFs2(wasiCompiler, ["compile", `${name}.kotoba`, "--target", "wasm32-browser", "--output", "out.wasm"], {
          [`${name}.kotoba`]: src,
        });
        assert.equal(wasi.status, 0, `${name} wasi stderr: ${wasi.stderr}`);
        const m = wasi.stdout.match(/KOTOBA_PLAY_HEX_BEGIN:[^\n]*:(\d+)\n([0-9a-f\n]*)KOTOBA_PLAY_HEX_END/);
        assert.ok(m, `${name} missing hex output`);
        const wasiBytes = Buffer.from(m[2].replace(/\s+/g, ""), "hex");
        assert.equal(Buffer.compare(wasiBytes, natBytes), 0, `${name} wasm bytes differ from native`);
      }

      const exSrc = join(dir, "exhaust.kotoba");
      const exOut = join(dir, "exhaust.wasm");
      writeFileSync(exSrc, EXHAUST_SRC);
      const exBuild = spawnSync(linuxAmu, ["compile", exSrc, "--target", "wasm32-wasi", "--output", exOut], { env, encoding: "utf8" });
      assert.equal(exBuild.status, 0, exBuild.stderr);
      const exRun = runWasiFs2(exOut, [], {});
      assert.notEqual(exRun.status, 0);
      assert.match(exRun.stderr, /:kind :arena :reason :vector-items-exhausted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
