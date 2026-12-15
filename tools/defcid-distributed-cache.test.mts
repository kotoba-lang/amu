// Comprehensive unit, distributed tiered L1/L2, fail-closed tamper refusal, and real native Amu
// warm-vs-cold speedup benchmark tests for tools/defcid-distributed-cache.mts (Wave 5B, KOTOBA-1047).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DefCidBuildCache,
  DefCidCacheError,
  DiskCacheStore,
  MemoryCacheStore,
  TieredDistributedCacheStore,
  buildModuleGraphIncremental,
  computeDefCidCacheKey,
  decodeDagCbor,
  encodeDagCbor,
  sha256Hex,
} from "./defcid-distributed-cache.mts";
import type { DefCidCacheErrorCode, ModuleBuildNode } from "./defcid-distributed-cache.mts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function resolveNativeAmuCompiler(): { readonly path: string; readonly isMacho: boolean } {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === "darwin" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
    assert.ok(existsSync(p), `missing native macOS compiler ${p}`);
    return { path: p, isMacho: true };
  }
  if (plat === "linux" && arch === "x64") {
    const p = path.join(REPO_ROOT, "bin/amu-linux-x86_64");
    assert.ok(existsSync(p), `missing native Linux x86_64 compiler ${p}`);
    return { path: p, isMacho: false };
  }
  if (plat === "linux" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-linux-static-root.elf");
    assert.ok(existsSync(p), `missing native Linux arm64 compiler ${p}`);
    return { path: p, isMacho: false };
  }
  throw new Error(`unsupported host platform: ${plat}/${arch}`);
}

function compileKotobaReal(workDir: string, moduleId: string, source: string, target: string): Buffer {
  const compiler = resolveNativeAmuCompiler();
  const srcName = `${moduleId}.kotoba`;
  const objName = `${moduleId}.o`;
  writeFileSync(path.join(workDir, srcName), source, "utf8");
  rmSync(path.join(workDir, objName), { force: true });
  const args = ["compile", srcName, "--target", target, "--output", objName, "--fuel", "2048"];

  if (compiler.isMacho) {
    const dirFd = openSync(workDir, "r");
    try {
      execFileSync(compiler.path, args, {
        cwd: workDir,
        stdio: ["ignore", "pipe", "pipe", dirFd],
        env: { PATH: "/usr/bin:/bin", LANG: "C" },
        encoding: "utf8",
        timeout: 120_000,
      });
    } finally {
      closeSync(dirFd);
    }
  } else {
    execFileSync(compiler.path, args, {
      cwd: workDir,
      env: {
        PATH: "/nonexistent",
        KEXE_ALLOW: "35,37,38,39",
        KEXE_CAP_RESOURCES_35: workDir,
        KEXE_STACK_BYTES: "8388608",
      },
      encoding: "utf8",
      timeout: 120_000,
    });
  }
  return readFileSync(path.join(workDir, objName));
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function expectCacheError(fn: () => unknown, code: DefCidCacheErrorCode): void {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof DefCidCacheError, `expected DefCidCacheError, got ${String(err)}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

describe("DefCID / KSL2 Distributed Incremental Build Cache (Wave 5B)", () => {
  it("encodes and decodes canonical RFC 8949 DAG-CBOR deterministically and rejects non-canonical inputs", () => {
    const a = encodeDagCbor({ zeta: 1, a: "short", bb: [true, false, null, -42, 300] });
    const b = encodeDagCbor({ bb: [true, false, null, -42, 300], a: "short", zeta: 1 });
    assert.equal(Buffer.compare(a, b), 0, "DAG-CBOR must be bit-identical regardless of JS key insertion order");
    assert.deepEqual(decodeDagCbor(a), { a: "short", bb: [true, false, null, -42, 300], zeta: 1 });

    // Refuse non-canonical 1-byte integer encoding for 5 (0x18 0x05 instead of 0x05)
    expectCacheError(() => decodeDagCbor(Buffer.from([0x18, 0x05])), "ECACHE_CORRUPT_OBJECT");
    // Refuse trailing bytes
    expectCacheError(() => decodeDagCbor(Buffer.concat([a, Buffer.from([0x00])])), "ECACHE_CORRUPT_OBJECT");
    // Refuse unsorted map keys: {"b": 1, "a": 2}
    const unsortedMap = Buffer.from([0xa2, 0x61, 0x62, 0x01, 0x61, 0x61, 0x02]);
    expectCacheError(() => decodeDagCbor(unsortedMap), "ECACHE_CORRUPT_OBJECT");
  });

  it("computes deterministic DAG-CBOR DefCID/KSL2 keys sensitive to source, target, compilerPin, and depDefCids", () => {
    const srcSha = sha256Hex("(ns m)");
    const depA = computeDefCidCacheKey({
      moduleId: "depA",
      sourceSha256: sha256Hex("(ns depA)"),
      targetTriple: "x86_64-aiueos-kernel-v1",
      compilerPin: "pin-v1",
      depDefCids: [],
    }).ksl2Key;
    const depB = computeDefCidCacheKey({
      moduleId: "depB",
      sourceSha256: sha256Hex("(ns depB)"),
      targetTriple: "x86_64-aiueos-kernel-v1",
      compilerPin: "pin-v1",
      depDefCids: [],
    }).ksl2Key;

    const k1 = computeDefCidCacheKey({
      moduleId: "app",
      sourceSha256: srcSha,
      targetTriple: "x86_64-aiueos-kernel-v1",
      compilerPin: "pin-v1",
      depDefCids: [depB, depA],
      flags: ["--fuel=2048", "--opt=2"],
    });
    const k2 = computeDefCidCacheKey({
      moduleId: "app",
      sourceSha256: srcSha,
      targetTriple: "x86_64-aiueos-kernel-v1",
      compilerPin: "pin-v1",
      depDefCids: [depA, depB],
      flags: ["--opt=2", "--fuel=2048"],
    });
    assert.equal(k1.ksl2Key, k2.ksl2Key, "depDefCids and flags ordering must be normalized");
    assert.match(k1.ksl2Key, /^ksl2-dagcbor-sha256-[0-9a-f]{64}$/);
    assert.ok(k1.cidV1Hex.startsWith("01711220"), "CIDv1 must use dag-cbor(0x71) + sha2-256(0x12, len 0x20)");

    // Different targetTriple -> different key
    const kDiffTarget = computeDefCidCacheKey({
      moduleId: "app",
      sourceSha256: srcSha,
      targetTriple: "aarch64-aiueos-kernel-v1",
      compilerPin: "pin-v1",
      depDefCids: [depA, depB],
    });
    assert.notEqual(k1.ksl2Key, kDiffTarget.ksl2Key);

    // Different compilerPin -> different key
    const kDiffPin = computeDefCidCacheKey({
      moduleId: "app",
      sourceSha256: srcSha,
      targetTriple: "x86_64-aiueos-kernel-v1",
      compilerPin: "pin-v2",
      depDefCids: [depA, depB],
    });
    assert.notEqual(k1.ksl2Key, kDiffPin.ksl2Key);
  });

  it("performs transitive multi-module invalidation while keeping unrelated modules cached and refuses cycles", () => {
    const cache = new DefCidBuildCache(new MemoryCacheStore());
    const makeGraph = (coreSource: string, compilerPin = "amu-pin-1"): ModuleBuildNode[] => [
      { moduleId: "app", source: "(ns app) (defn main [] 1)", deps: ["mid"], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin },
      { moduleId: "mid", source: "(ns mid) (defn f [x] x)", deps: ["core"], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin },
      { moduleId: "core", source: coreSource, deps: [], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin },
      { moduleId: "util", source: "(ns util) (defn u [] 9)", deps: [], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin },
    ];
    const synthCompile = (node: ModuleBuildNode): Uint8Array =>
      Buffer.from(`OBJ:${node.moduleId}:${sha256Hex(node.source)}:${node.compilerPin}`, "utf8");

    // 1. Cold build
    const r1 = buildModuleGraphIncremental(makeGraph("(ns core) (defn c [] 1)"), cache, synthCompile);
    assert.equal(r1.misses, 4);
    assert.equal(r1.hits, 0);
    assert.ok(r1.buildOrder.indexOf("core") < r1.buildOrder.indexOf("mid"));
    assert.ok(r1.buildOrder.indexOf("mid") < r1.buildOrder.indexOf("app"));

    // 2. Warm build -> 4/4 hits
    const r2 = buildModuleGraphIncremental(makeGraph("(ns core) (defn c [] 1)"), cache, synthCompile);
    assert.equal(r2.hits, 4);
    assert.equal(r2.misses, 0);

    // 3. Mutate leaf "core" -> core, mid, app rebuild transitively; "util" stays cached!
    const r3 = buildModuleGraphIncremental(makeGraph("(ns core) (defn c [] 2)"), cache, synthCompile);
    assert.deepEqual(r3.rebuiltModules, ["core", "mid", "app"]);
    assert.deepEqual(r3.cachedModules, ["util"]);
    assert.equal(r3.hits, 1);
    assert.equal(r3.misses, 3);

    // 4. Cycle refusal
    expectCacheError(
      () =>
        buildModuleGraphIncremental(
          [
            { moduleId: "a", source: "a", deps: ["b"], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin: "p" },
            { moduleId: "b", source: "b", deps: ["a"], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin: "p" },
          ],
          cache,
          synthCompile,
        ),
      "ECACHE_DEP_CYCLE",
    );

    // 5. Missing dep refusal
    expectCacheError(
      () =>
        buildModuleGraphIncremental(
          [{ moduleId: "a", source: "a", deps: ["nonexistent"], targetTriple: "x86_64-aiueos-kernel-v1", compilerPin: "p" }],
          cache,
          synthCompile,
        ),
      "ECACHE_MISSING_DEP",
    );
  });

  it("supports L1/L2 distributed tiered cache promotion and refuses corrupted/tampered cache objects fail-closed", () => {
    withTempDir("amu-defcid-tamper-", (dir) => {
      const l1Disk = new DiskCacheStore(path.join(dir, "node1-l1"));
      const l2Remote = new MemoryCacheStore();
      const node1Tiered = new TieredDistributedCacheStore(l1Disk, l2Remote);
      const node1Cache = new DefCidBuildCache(node1Tiered);
      const node2Cache = new DefCidBuildCache(l2Remote);

      const key = computeDefCidCacheKey({
        moduleId: "shared_kernel",
        sourceSha256: sha256Hex("(ns shared_kernel)"),
        targetTriple: "x86_64-aiueos-kernel-v1",
        compilerPin: "pin-dist-1",
        depDefCids: [],
      });
      const artifact = Buffer.from("ELF64-VERIFIED-OBJECT-BYTES", "utf8");

      // Node 2 publishes to shared L2 remote cache
      node2Cache.put(key, artifact);

      // Node 1 fetches from empty L1 -> L2 hit -> verified -> promoted into L1 disk!
      const hit1 = node1Cache.get(key);
      assert.ok(hit1 !== null);
      assert.equal(Buffer.compare(hit1.artifactBytes, artifact), 0);
      assert.equal(node1Tiered.stats.l2Hits, 1);
      assert.equal(node1Tiered.stats.l1Hits, 0);

      // Second read on Node 1 hits L1 directly!
      const hit2 = node1Cache.get(key);
      assert.ok(hit2 !== null);
      assert.equal(node1Tiered.stats.l1Hits, 1);

      // Tamper #1: flip 1 byte in artifact blob on disk -> ECACHE_TAMPERED_ARTIFACT
      const blobFile = l1Disk.blobPath(hit1.artifactSha256);
      const origBlob = readFileSync(blobFile);
      const tamperedBlob = Buffer.from(origBlob);
      tamperedBlob[0] ^= 0xff;
      writeFileSync(blobFile, tamperedBlob);
      expectCacheError(() => node1Cache.get(key), "ECACHE_TAMPERED_ARTIFACT");
      writeFileSync(blobFile, origBlob); // restore

      // Tamper #2: corrupt DAG-CBOR envelope on disk -> ECACHE_CORRUPT_OBJECT
      const envFile = l1Disk.envelopePath(key.ksl2Key);
      const origEnv = readFileSync(envFile);
      writeFileSync(envFile, Buffer.from([0xff, 0x00, 0x01]));
      expectCacheError(() => node1Cache.get(key), "ECACHE_CORRUPT_OBJECT");

      // Tamper #3: envelope claims wrong compilerPin -> recomputed DefCID mismatch -> ECACHE_KEY_MISMATCH
      const spoofedEnv = encodeDagCbor({
        schema: "amu.defcid.cache.entry.v1",
        ksl2Key: key.ksl2Key,
        cidV1Hex: key.cidV1Hex,
        moduleId: "shared_kernel",
        sourceSha256: key.input.sourceSha256,
        targetTriple: "x86_64-aiueos-kernel-v1",
        compilerPin: "SPOOFED-COMPILER-PIN",
        depDefCids: [],
        flags: [],
        artifactSha256: hit1.artifactSha256,
        artifactSize: origBlob.length,
      });
      writeFileSync(envFile, spoofedEnv);
      expectCacheError(() => node1Cache.get(key), "ECACHE_KEY_MISMATCH");
      writeFileSync(envFile, origEnv); // restore

      // Tamper #4: path traversal key rejected fail-closed
      expectCacheError(() => l1Disk.getEnvelope("../../../etc/passwd"), "ECACHE_INVALID_KEY");
    });
  });

  it("demonstrates verified warm-vs-cold build speedup on real multi-module native Amu compilations", () => {
    withTempDir("amu-defcid-bench-", (dir) => {
      const workDir = path.join(dir, "work");
      const cacheDir = path.join(dir, "cache");
      const compilerPin = sha256Hex(readFileSync(resolveNativeAmuCompiler().path));
      const cache = new DefCidBuildCache(new DiskCacheStore(cacheDir));

      const modules: ModuleBuildNode[] = [];
      for (let i = 0; i < 6; i++) {
        const modId = `mod_${i}`;
        const src = [
          `(ns ${modId} (:export [f_${i} g_${i}]))`,
          `(defn f_${i} [x :i64] :i64 (+ (* x ${i + 2}) ${i + 1}))`,
          `(defn g_${i} [x :i64 y :i64] :i64 (if (< x y) (+ x ${i + 10}) (- x y)))`,
          "",
        ].join("\n");
        modules.push({
          moduleId: modId,
          source: src,
          deps: i === 0 ? [] : [`mod_${i - 1}`],
          targetTriple: "x86_64-aiueos-kernel-v1",
          compilerPin,
        });
      }

      const compile = (node: ModuleBuildNode): Uint8Array =>
        compileKotobaReal(workDir, node.moduleId, node.source, node.targetTriple);

      // Ensure workDir exists
      rmSync(workDir, { recursive: true, force: true });
      const workStore = new DiskCacheStore(workDir);
      void workStore;

      // Cold build (real native Amu compiler compiles all 6 modules)
      const cold = buildModuleGraphIncremental(modules, cache, compile);
      assert.equal(cold.misses, 6);
      assert.equal(cold.hits, 0);

      // Warm build (100% content-addressed DefCID cache hits with SHA-256 + DAG-CBOR verification)
      const warm = buildModuleGraphIncremental(modules, cache, compile);
      assert.equal(warm.hits, 6);
      assert.equal(warm.misses, 0);

      // Bit-for-bit identical artifact verification
      for (const m of modules) {
        const cOut = cold.outcomes.get(m.moduleId)!;
        const wOut = warm.outcomes.get(m.moduleId)!;
        assert.equal(wOut.artifactSha256, cOut.artifactSha256);
        assert.equal(Buffer.compare(wOut.artifactBytes, cOut.artifactBytes), 0);
      }

      // Warm build must be strictly faster than cold native compilation
      assert.ok(
        warm.totalMs < cold.totalMs,
        `expected warm DefCID cache (${warm.totalMs.toFixed(2)}ms) < cold native compile (${cold.totalMs.toFixed(2)}ms)`,
      );

      // Mutate mod_4 -> only mod_4 and mod_5 rebuild; mod_0..mod_3 stay cached!
      const updated = modules.map((m) =>
        m.moduleId === "mod_4"
          ? { ...m, source: m.source.replace("+ (* x 6) 5", "+ (* x 6) 99") }
          : m,
      );
      const incr = buildModuleGraphIncremental(updated, cache, compile);
      assert.equal(incr.hits, 4);
      assert.equal(incr.misses, 2);
      assert.deepEqual(incr.rebuiltModules, ["mod_4", "mod_5"]);
      assert.deepEqual(incr.cachedModules, ["mod_0", "mod_1", "mod_2", "mod_3"]);
    });
  });
});
