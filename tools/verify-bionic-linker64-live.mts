// Live Android 17 Bionic /system/bin/linker64 execution verifier for Amu-compiled ET_DYN .so
// (KOTOBA-1045 / KOTOBA-1047, Wave 5B).
//
// Modes:
//   --mode dry-run               Compiles real Amu x86_64 ET_REL -> ET_DYN .so (with PT_TLS,
//                                DT_VERSYM/DT_VERDEF, .eh_frame, DWARF v4), verifies fail-closed
//                                offline without touching gad/adb. Safe for CI.
//   --mode live-gad-cuttlefish   Compiles host Bionic x86_64 dlopen/dlsym probe, verifies gad
//                                Cuttlefish device identity (127.0.0.1:6520, vsoc_x86_64_only,
//                                Android 17), runs probe under live /system/bin/linker64, verifies
//                                exact symbol return values & W^X /proc/self/maps, cleans up
//                                /data/local/tmp/amu-bionic-verify/ in finally, and writes receipt.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EM_X86_64,
  emitElf64EtDyn,
  parseElf64EtRel,
  verifyElf64EtDyn,
} from "./elf64-et-dyn-emitter.mts";

export const REQUIRED_CUTTLEFISH_SERIAL = "127.0.0.1:6520";
export const REQUIRED_CUTTLEFISH_DEVICE = "vsoc_x86_64_only";
export const REQUIRED_ANDROID_RELEASE = "17";
export const REMOTE_VERIFY_DIR = "/data/local/tmp/amu-bionic-verify";
export const DEFAULT_GAD_HOST = "gad";

export type BionicVerifyErrorCode =
  | "EBIONIC_FORBIDDEN_DEVICE"
  | "EBIONIC_TOOLCHAIN_MISSING"
  | "EBIONIC_COMPILE_FAILED"
  | "EBIONIC_REMOTE_EXEC_FAILED"
  | "EBIONIC_PROBE_ASSERTION_FAILED"
  | "EBIONIC_CLEANUP_FAILED";

export class BionicVerifyError extends Error {
  readonly code: BionicVerifyErrorCode;

  constructor(code: BionicVerifyErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "BionicVerifyError";
    this.code = code;
  }
}

export function assertAllowedAdbDevice(
  serial: string,
  productDevice: string,
  androidRelease: string,
): void {
  const cleanSerial = serial.trim();
  const cleanDevice = productDevice.trim();
  const cleanRelease = androidRelease.trim();

  if (cleanSerial !== REQUIRED_CUTTLEFISH_SERIAL) {
    throw new BionicVerifyError(
      "EBIONIC_FORBIDDEN_DEVICE",
      `refusing adb serial "${cleanSerial}": only "${REQUIRED_CUTTLEFISH_SERIAL}" (Cuttlefish Android 17) is allowed`,
    );
  }
  if (cleanDevice !== REQUIRED_CUTTLEFISH_DEVICE) {
    throw new BionicVerifyError(
      "EBIONIC_FORBIDDEN_DEVICE",
      `refusing ro.product.device="${cleanDevice}": expected "${REQUIRED_CUTTLEFISH_DEVICE}"`,
    );
  }
  if (cleanRelease !== REQUIRED_ANDROID_RELEASE) {
    throw new BionicVerifyError(
      "EBIONIC_FORBIDDEN_DEVICE",
      `refusing ro.build.version.release="${cleanRelease}": expected "${REQUIRED_ANDROID_RELEASE}"`,
    );
  }
}

export const AMU_BIONIC_KOTOBA_SOURCE = [
  "(ns amu_bionic_live (:export [add1 mul2 sum6 bump_ticks bionic_abs]))",
  "(defn- extern-llabs [x :i64] :i64 0)",
  "(defn- cell-load-0 [] :i64 0)",
  "(defn- cell-store-0 [v :i64] :i64 0)",
  "(defn- cell-name-0-amu_ticks [] :i64 0)",
  "(defn add1 [x :i64] :i64 (+ x 1))",
  "(defn mul2 [x :i64 y :i64] :i64 (* x y))",
  "(defn sum6 [a0 :i64 a1 :i64 a2 :i64 a3 :i64 a4 :i64 a5 :i64] :i64 (+ a0 (+ a1 (+ a2 (+ a3 (+ a4 a5))))))",
  "(defn bump_ticks [delta :i64] :i64 (cell-store-0 (+ (cell-load-0) delta)))",
  "(defn bionic_abs [x :i64] :i64 (extern-llabs x))",
  "",
].join("\n");

export const BIONIC_PROBE_C_SOURCE = [
  "#include <dlfcn.h>",
  "#include <stdint.h>",
  "#include <stdio.h>",
  "#include <stdlib.h>",
  "#include <string.h>",
  "",
  "typedef int64_t (*fn1_t)(int64_t);",
  "typedef int64_t (*fn2_t)(int64_t, int64_t);",
  "typedef int64_t (*fn6_t)(int64_t, int64_t, int64_t, int64_t, int64_t, int64_t);",
  "",
  "static void *must_sym(void *h, const char *name) {",
  "  (void)dlerror();",
  "  void *p = dlsym(h, name);",
  "  const char *err = dlerror();",
  "  if (err != NULL || p == NULL) {",
  "    fprintf(stderr, \"dlsym_failed:%s:%s\\n\", name, err ? err : \"null\");",
  "    exit(2);",
  "  }",
  "  return p;",
  "}",
  "",
  "int main(int argc, char **argv) {",
  "  const char *so_path = (argc > 1) ? argv[1] : \"./libamu_x64_bionic.so\";",
  "  (void)dlerror();",
  "  void *h = dlopen(so_path, RTLD_NOW | RTLD_LOCAL);",
  "  const char *open_err = dlerror();",
  "  if (h == NULL || open_err != NULL) {",
  "    fprintf(stderr, \"dlopen_failed:%s\\n\", open_err ? open_err : \"null\");",
  "    return 1;",
  "  }",
  "",
  "  fn1_t add1 = (fn1_t)must_sym(h, \"add1\");",
  "  fn2_t mul2 = (fn2_t)must_sym(h, \"mul2\");",
  "  fn6_t sum6 = (fn6_t)must_sym(h, \"sum6\");",
  "  fn1_t bump_ticks = (fn1_t)must_sym(h, \"bump_ticks\");",
  "  fn1_t bionic_abs = (fn1_t)must_sym(h, \"bionic_abs\");",
  "  int64_t *amu_ticks = (int64_t *)must_sym(h, \"amu_ticks\");",
  "",
  "  int64_t r_add1 = add1(41);",
  "  int64_t r_mul2 = mul2(6, 7);",
  "  int64_t r_sum6 = sum6(1, 2, 3, 4, 5, 6);",
  "  int64_t r_bump1 = bump_ticks(10);",
  "  int64_t r_bump2 = bump_ticks(32);",
  "  int64_t r_ticks = *amu_ticks;",
  "  int64_t r_abs = bionic_abs(-1337);",
  "",
  "  int has_ro = 0, has_rx = 0, has_rw = 0, rwx_count = 0, linker64_seen = 0, so_maps = 0;",
  "  FILE *mf = fopen(\"/proc/self/maps\", \"r\");",
  "  if (mf != NULL) {",
  "    char line[1024];",
  "    while (fgets(line, sizeof(line), mf) != NULL) {",
  "      if (strstr(line, \"linker64\") != NULL) linker64_seen = 1;",
  "      if (strstr(line, \"libamu_x64_bionic.so\") != NULL) {",
  "        so_maps++;",
  "        if (strstr(line, \" r--p \") != NULL) has_ro = 1;",
  "        if (strstr(line, \" r-xp \") != NULL) has_rx = 1;",
  "        if (strstr(line, \" rw-p \") != NULL) has_rw = 1;",
  "        if (strstr(line, \" rwxp \") != NULL || strstr(line, \" rwx\") != NULL) rwx_count++;",
  "      }",
  "    }",
  "    fclose(mf);",
  "  }",
  "",
  "  int close_rc = dlclose(h);",
  "  int ok = (r_add1 == 42) && (r_mul2 == 42) && (r_sum6 == 21) &&",
  "           (r_bump1 == 10) && (r_bump2 == 42) && (r_ticks == 42) &&",
  "           (r_abs == 1337) && (so_maps >= 3) && (has_ro == 1) &&",
  "           (has_rx == 1) && (has_rw == 1) && (rwx_count == 0) &&",
  "           (linker64_seen == 1) && (close_rc == 0);",
  "",
  "  printf(\"{\\\"ok\\\":%s,\\\"dlerror\\\":null,\\\"add1_41\\\":%lld,\\\"mul2_6_7\\\":%lld,\\\"sum6_1_to_6\\\":%lld,\"",
  "         \"\\\"bump_ticks_10\\\":%lld,\\\"bump_ticks_32\\\":%lld,\\\"amu_ticks\\\":%lld,\\\"bionic_abs_neg1337\\\":%lld,\"",
  "         \"\\\"maps\\\":{\\\"soSegments\\\":%d,\\\"hasRo\\\":%s,\\\"hasRx\\\":%s,\\\"hasRw\\\":%s,\\\"rwxViolations\\\":%d,\\\"linker64Mapped\\\":%s},\"",
  "         \"\\\"dlcloseRc\\\":%d}\\n\",",
  "         ok ? \"true\" : \"false\",",
  "         (long long)r_add1, (long long)r_mul2, (long long)r_sum6,",
  "         (long long)r_bump1, (long long)r_bump2, (long long)r_ticks, (long long)r_abs,",
  "         so_maps, has_ro ? \"true\" : \"false\", has_rx ? \"true\" : \"false\",",
  "         has_rw ? \"true\" : \"false\", rwx_count, linker64_seen ? \"true\" : \"false\", close_rc);",
  "  return ok ? 0 : 3;",
  "}",
  "",
].join("\n");

export interface ProbeExecutionPayload {
  readonly ok: boolean;
  readonly dlerror: string | null;
  readonly add1_41: number;
  readonly mul2_6_7: number;
  readonly sum6_1_to_6: number;
  readonly bump_ticks_10: number;
  readonly bump_ticks_32: number;
  readonly amu_ticks: number;
  readonly bionic_abs_neg1337: number;
  readonly maps: {
    readonly soSegments: number;
    readonly hasRo: boolean;
    readonly hasRx: boolean;
    readonly hasRw: boolean;
    readonly rwxViolations: number;
    readonly linker64Mapped: boolean;
  };
  readonly dlcloseRc: number;
}

export interface BionicLiveVerificationReceipt {
  readonly schema: "amu.bionic.linker64.live.v1";
  readonly mode: "dry-run" | "live-gad-cuttlefish";
  readonly verifiedAtUtc: string;
  readonly status: "passed";
  readonly compiler: {
    readonly path: string;
    readonly sha256: string;
    readonly target: "x86_64-aiueos-kernel-v1";
  };
  readonly artifacts: {
    readonly etRelBytes: number;
    readonly etRelSha256: string;
    readonly etDynSoname: string;
    readonly etDynBytes: number;
    readonly etDynSha256: string;
    readonly exports: readonly string[];
    readonly imports: readonly string[];
    readonly hasPtTls: boolean;
    readonly hasSymbolVersioning: boolean;
    readonly hasEhFrame: boolean;
    readonly hasDwarfV4: boolean;
    readonly wxViolations: 0;
    readonly textRelocations: 0;
  };
  readonly probeCompiler: {
    readonly kind: "android-ndk-clang" | "zig-cc" | "none";
    readonly binary: string | null;
    readonly probeBytes: number | null;
    readonly probeSha256: string | null;
  };
  readonly liveExecution: {
    readonly gadHost: string;
    readonly adbSerial: string;
    readonly productDevice: string;
    readonly androidRelease: string;
    readonly remoteDir: string;
    readonly cleanedUp: boolean;
    readonly readelfChecked: boolean;
    readonly probeResult: ProbeExecutionPayload;
  } | null;
}

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function resolveNativeAmuCompiler(): { readonly path: string; readonly isMacho: boolean } {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === "darwin" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-macos/amu-full-root.macho");
    if (!existsSync(p)) {
      throw new BionicVerifyError("EBIONIC_TOOLCHAIN_MISSING", `missing native macOS compiler: ${p}`);
    }
    return { path: p, isMacho: true };
  }
  if (plat === "linux" && arch === "x64") {
    const p = path.join(REPO_ROOT, "bin/amu-linux-x86_64");
    if (!existsSync(p)) {
      throw new BionicVerifyError("EBIONIC_TOOLCHAIN_MISSING", `missing native Linux x86_64 compiler: ${p}`);
    }
    return { path: p, isMacho: false };
  }
  if (plat === "linux" && arch === "arm64") {
    const p = path.join(REPO_ROOT, "seed/bootstrap/aarch64-linux-static-root.elf");
    if (!existsSync(p)) {
      throw new BionicVerifyError("EBIONIC_TOOLCHAIN_MISSING", `missing native Linux arm64 compiler: ${p}`);
    }
    return { path: p, isMacho: false };
  }
  throw new BionicVerifyError("EBIONIC_TOOLCHAIN_MISSING", `unsupported platform ${plat}/${arch}`);
}

export function resolveAndroidX64ProbeCompiler(): {
  readonly kind: "android-ndk-clang" | "zig-cc" | "none";
  readonly binary: string | null;
} {
  const candidates: string[] = [];
  const envNdk = process.env.ANDROID_NDK_HOME ?? process.env.ANDROID_NDK_ROOT;
  if (envNdk) candidates.push(envNdk);

  const macNdkRoot = path.join(os.homedir(), "Library/Android/sdk/ndk");
  if (existsSync(macNdkRoot)) {
    const versions = readdirSync(macNdkRoot).sort().reverse();
    for (const v of versions) {
      candidates.push(path.join(macNdkRoot, v));
    }
  }
  const linuxNdkRoot = path.join(os.homedir(), "Android/Sdk/ndk");
  if (existsSync(linuxNdkRoot)) {
    const versions = readdirSync(linuxNdkRoot).sort().reverse();
    for (const v of versions) {
      candidates.push(path.join(linuxNdkRoot, v));
    }
  }

  const hostTag = process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64";
  for (const ndkDir of candidates) {
    const binDir = path.join(ndkDir, "toolchains/llvm/prebuilt", hostTag, "bin");
    if (!existsSync(binDir)) continue;
    for (const api of [35, 34, 33, 31, 30, 29]) {
      const clang = path.join(binDir, `x86_64-linux-android${api}-clang`);
      if (existsSync(clang)) {
        return { kind: "android-ndk-clang", binary: clang };
      }
    }
  }

  for (const zigPath of ["/opt/homebrew/bin/zig", "/usr/local/bin/zig", "/usr/bin/zig"]) {
    if (existsSync(zigPath)) {
      return { kind: "zig-cc", binary: zigPath };
    }
  }
  return { kind: "none", binary: null };
}

function compileAmuX64Object(workDir: string): {
  readonly compilerPath: string;
  readonly compilerSha256: string;
  readonly objectBytes: Buffer;
} {
  const compiler = resolveNativeAmuCompiler();
  const srcName = "amu_bionic_live.kotoba";
  const objName = "amu_bionic_live.o";
  writeFileSync(path.join(workDir, srcName), AMU_BIONIC_KOTOBA_SOURCE, "utf8");

  const args = [
    "compile",
    srcName,
    "--target",
    "x86_64-aiueos-kernel-v1",
    "--output",
    objName,
    "--fuel",
    "4096",
  ];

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

  const objBytes = readFileSync(path.join(workDir, objName));
  const parsed = parseElf64EtRel(objBytes);
  if (parsed.machine !== EM_X86_64) {
    throw new BionicVerifyError("EBIONIC_COMPILE_FAILED", `expected EM_X86_64 object, got ${parsed.machine}`);
  }
  return {
    compilerPath: path.relative(REPO_ROOT, compiler.path),
    compilerSha256: sha256Hex(readFileSync(compiler.path)),
    objectBytes: objBytes,
  };
}

function compileBionicProbeBinary(
  workDir: string,
  toolchain: { readonly kind: "android-ndk-clang" | "zig-cc" | "none"; readonly binary: string | null },
): { readonly probePath: string; readonly probeBytes: Buffer } | null {
  if (toolchain.kind === "none" || !toolchain.binary) {
    return null;
  }
  const cPath = path.join(workDir, "amu_bionic_probe.c");
  const outPath = path.join(workDir, "amu_bionic_probe");
  writeFileSync(cPath, BIONIC_PROBE_C_SOURCE, "utf8");

  if (toolchain.kind === "android-ndk-clang") {
    const res = spawnSync(
      toolchain.binary,
      ["-O2", "-fPIE", "-pie", "-Wall", "-Wextra", cPath, "-ldl", "-o", outPath],
      { encoding: "utf8", timeout: 60_000 },
    );
    if (res.status !== 0) {
      throw new BionicVerifyError(
        "EBIONIC_COMPILE_FAILED",
        `NDK clang probe compile failed (exit ${res.status}): ${res.stderr}`,
      );
    }
    return { probePath: outPath, probeBytes: readFileSync(outPath) };
  }

  // zig-cc fallback (Note: zig 0.15 does not ship bionic libc sysroot; requires NDK for full libc/libdl probe)
  const res = spawnSync(
    toolchain.binary,
    ["cc", "-target", "x86_64-linux-android", "-O2", "-fPIE", "-pie", cPath, "-ldl", "-o", outPath],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (res.status !== 0) {
    return null;
  }
  return { probePath: outPath, probeBytes: readFileSync(outPath) };
}

function sshGad(gadHost: string, remoteCmd: string): string {
  const res = spawnSync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", gadHost, remoteCmd],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (res.status !== 0) {
    throw new BionicVerifyError(
      "EBIONIC_REMOTE_EXEC_FAILED",
      `ssh ${gadHost} failed (exit ${res.status}): ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
  return res.stdout;
}

function scpToGad(gadHost: string, localPaths: readonly string[], remoteDir: string): void {
  const res = spawnSync(
    "scp",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...localPaths, `${gadHost}:${remoteDir}/`],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (res.status !== 0) {
    throw new BionicVerifyError(
      "EBIONIC_REMOTE_EXEC_FAILED",
      `scp to ${gadHost}:${remoteDir} failed (exit ${res.status}): ${res.stderr.trim()}`,
    );
  }
}

export function validateProbePayload(payload: ProbeExecutionPayload): void {
  if (!payload.ok || payload.dlerror !== null) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `Bionic probe reported failure: ${JSON.stringify(payload)}`,
    );
  }
  if (payload.add1_41 !== 42) {
    throw new BionicVerifyError("EBIONIC_PROBE_ASSERTION_FAILED", `add1(41) expected 42, got ${payload.add1_41}`);
  }
  if (payload.mul2_6_7 !== 42) {
    throw new BionicVerifyError("EBIONIC_PROBE_ASSERTION_FAILED", `mul2(6,7) expected 42, got ${payload.mul2_6_7}`);
  }
  if (payload.sum6_1_to_6 !== 21) {
    throw new BionicVerifyError("EBIONIC_PROBE_ASSERTION_FAILED", `sum6(1..6) expected 21, got ${payload.sum6_1_to_6}`);
  }
  if (payload.bump_ticks_10 !== 10 || payload.bump_ticks_32 !== 42 || payload.amu_ticks !== 42) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `stateful cell mismatch: bump1=${payload.bump_ticks_10}, bump2=${payload.bump_ticks_32}, amu_ticks=${payload.amu_ticks}`,
    );
  }
  if (payload.bionic_abs_neg1337 !== 1337) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `bionic_abs(-1337) expected 1337, got ${payload.bionic_abs_neg1337}`,
    );
  }
  if (
    !payload.maps.hasRo ||
    !payload.maps.hasRx ||
    !payload.maps.hasRw ||
    payload.maps.rwxViolations !== 0 ||
    !payload.maps.linker64Mapped
  ) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `/proc/self/maps W^X / linker64 invariant failed: ${JSON.stringify(payload.maps)}`,
    );
  }
  if (payload.dlcloseRc !== 0) {
    throw new BionicVerifyError("EBIONIC_PROBE_ASSERTION_FAILED", `dlclose returned ${payload.dlcloseRc}`);
  }
}

export interface RunBionicVerifierOptions {
  readonly mode: "dry-run" | "live-gad-cuttlefish";
  readonly gadHost?: string;
  readonly adbSerial?: string;
  readonly writeEvidencePath?: string;
}

export function runBionicLinker64Verification(
  options: RunBionicVerifierOptions,
): BionicLiveVerificationReceipt {
  const workDir = mkdtempSync(path.join(os.tmpdir(), "amu-bionic-live-"));
  try {
    // 1. Compile real Amu x86_64-aiueos-kernel-v1 ET_REL object
    const compiled = compileAmuX64Object(workDir);

    // 2. Emit W^X full-RELRO ET_DYN .so with PT_TLS, Symbol Versioning, .eh_frame, DWARF v4
    const emitted = emitElf64EtDyn(compiled.objectBytes, {
      soname: "libamu_x64_bionic.so",
      needed: ["libc.so"],
      tls: {
        tdata: Buffer.from([0x2a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
        tbssSize: 24,
        align: 16,
        symbols: [{ name: "amu_tls_magic", offset: 0n, size: 8n }],
      },
      symbolVersioning: { versionName: "AMU_BIONIC_1.0" },
      emitEhFrame: true,
      emitDwarf: { sourceFile: "amu_bionic_live.kotoba" },
    });

    const verified = verifyElf64EtDyn(emitted.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_x64_bionic.so",
      requirePlt: true,
      requireRelro: true,
      requireTls: true,
      requireVersioning: true,
      requireEhFrame: true,
      requireDwarf: true,
    });

    const soPath = path.join(workDir, "libamu_x64_bionic.so");
    writeFileSync(soPath, emitted.bytes);

    // 3. Compile Android 17 Bionic x86_64 probe executable (if toolchain present)
    const probeToolchain = resolveAndroidX64ProbeCompiler();
    const probeCompiled = compileBionicProbeBinary(workDir, probeToolchain);

    let liveExecution: BionicLiveVerificationReceipt["liveExecution"] = null;

    if (options.mode === "live-gad-cuttlefish") {
      const gadHost = options.gadHost ?? DEFAULT_GAD_HOST;
      const adbSerial = options.adbSerial ?? REQUIRED_CUTTLEFISH_SERIAL;

      // Fail-closed serial check BEFORE any remote adb call
      if (adbSerial !== REQUIRED_CUTTLEFISH_SERIAL) {
        assertAllowedAdbDevice(adbSerial, "", "");
      }
      if (!probeCompiled) {
        throw new BionicVerifyError(
          "EBIONIC_TOOLCHAIN_MISSING",
          "live-gad-cuttlefish mode requires Android NDK x86_64-linux-android clang to link -ldl Bionic probe",
        );
      }

      // Query Cuttlefish device identity strictly via -s 127.0.0.1:6520
      const productDevice = sshGad(
        gadHost,
        `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell getprop ro.product.device`,
      ).trim();
      const androidRelease = sshGad(
        gadHost,
        `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell getprop ro.build.version.release`,
      ).trim();

      // FAIL-CLOSED device assertion!
      assertAllowedAdbDevice(adbSerial, productDevice, androidRelease);

      const gadStageDir = `/tmp/amu-bionic-stage-${Date.now()}-${process.pid}`;
      let cleanedUp = false;
      let readelfChecked = false;
      let probeResult: ProbeExecutionPayload;

      try {
        sshGad(gadHost, `mkdir -p ${gadStageDir}`);
        scpToGad(gadHost, [soPath, probeCompiled.probePath], gadStageDir);

        // Independently inspect emitted .so on gad Linux with GNU readelf -W -S -l -V -d -r -wi -wf
        const readelfOut = sshGad(
          gadHost,
          `readelf -W -S -l -V -d -r -wi -wf ${gadStageDir}/libamu_x64_bionic.so`,
        );
        if (
          !readelfOut.includes("TLS") ||
          !readelfOut.includes("GNU_RELRO") ||
          !readelfOut.includes("AMU_BIONIC_1.0") ||
          !readelfOut.includes("DW_TAG_compile_unit") ||
          !readelfOut.includes("R_X86_64_JUMP_SLOT") ||
          !readelfOut.includes("llabs")
        ) {
          throw new BionicVerifyError(
            "EBIONIC_PROBE_ASSERTION_FAILED",
            "gad readelf inspection did not confirm TLS/RELRO/AMU_BIONIC_1.0/DWARF/JUMP_SLOT(llabs)",
          );
        }
        readelfChecked = true;

        // Push to /data/local/tmp/amu-bionic-verify/ and run under live Android 17 /system/bin/linker64
        sshGad(
          gadHost,
          [
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "rm -rf ${REMOTE_VERIFY_DIR} && mkdir -p ${REMOTE_VERIFY_DIR}"`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/libamu_x64_bionic.so ${REMOTE_VERIFY_DIR}/libamu_x64_bionic.so`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/amu_bionic_probe ${REMOTE_VERIFY_DIR}/amu_bionic_probe`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "chmod 0755 ${REMOTE_VERIFY_DIR}/amu_bionic_probe ${REMOTE_VERIFY_DIR}/libamu_x64_bionic.so"`,
          ].join(" && "),
        );

        const execOut = sshGad(
          gadHost,
          `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "LD_LIBRARY_PATH=${REMOTE_VERIFY_DIR} ${REMOTE_VERIFY_DIR}/amu_bionic_probe ${REMOTE_VERIFY_DIR}/libamu_x64_bionic.so"`,
        ).trim();

        const jsonLine = execOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.startsWith("{") && l.endsWith("}"))
          .pop();
        if (!jsonLine) {
          throw new BionicVerifyError(
            "EBIONIC_PROBE_ASSERTION_FAILED",
            `unexpected probe stdout without JSON payload: ${execOut}`,
          );
        }
        probeResult = JSON.parse(jsonLine) as ProbeExecutionPayload;
        validateProbePayload(probeResult);
      } finally {
        // ALWAYS clean up /data/local/tmp/amu-bionic-verify/ on Cuttlefish AND stage dir on gad
        try {
          sshGad(
            gadHost,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "rm -rf ${REMOTE_VERIFY_DIR} && test ! -e ${REMOTE_VERIFY_DIR}"`,
          );
          cleanedUp = true;
        } catch {
          cleanedUp = false;
        }
        try {
          sshGad(gadHost, `rm -rf ${gadStageDir}`);
        } catch {
          // Best-effort host stage cleanup
        }
      }

      if (!cleanedUp) {
        throw new BionicVerifyError(
          "EBIONIC_CLEANUP_FAILED",
          `failed to confirm cleanup of ${REMOTE_VERIFY_DIR} on ${REQUIRED_CUTTLEFISH_SERIAL}`,
        );
      }

      liveExecution = {
        gadHost,
        adbSerial: REQUIRED_CUTTLEFISH_SERIAL,
        productDevice,
        androidRelease,
        remoteDir: REMOTE_VERIFY_DIR,
        cleanedUp,
        readelfChecked,
        probeResult,
      };
    }

    const receipt: BionicLiveVerificationReceipt = {
      schema: "amu.bionic.linker64.live.v1",
      mode: options.mode,
      verifiedAtUtc: new Date().toISOString(),
      status: "passed",
      compiler: {
        path: compiled.compilerPath,
        sha256: compiled.compilerSha256,
        target: "x86_64-aiueos-kernel-v1",
      },
      artifacts: {
        etRelBytes: compiled.objectBytes.length,
        etRelSha256: sha256Hex(compiled.objectBytes),
        etDynSoname: verified.soname,
        etDynBytes: emitted.bytes.length,
        etDynSha256: sha256Hex(emitted.bytes),
        exports: verified.exportedSymbols.map((s) => s.name).sort(),
        imports: verified.importedSymbols.map((s) => s.name).sort(),
        hasPtTls: verified.tlsSegment !== null,
        hasSymbolVersioning: verified.versioning !== null,
        hasEhFrame: verified.ehFrame !== null,
        hasDwarfV4: verified.dwarf !== null && verified.dwarf.version === 4,
        wxViolations: verified.wxViolations,
        textRelocations: verified.textRelocations,
      },
      probeCompiler: {
        kind: probeToolchain.kind,
        binary: probeToolchain.binary ? path.basename(probeToolchain.binary) : null,
        probeBytes: probeCompiled ? probeCompiled.probeBytes.length : null,
        probeSha256: probeCompiled ? sha256Hex(probeCompiled.probeBytes) : null,
      },
      liveExecution,
    };

    if (options.writeEvidencePath) {
      const absOut = path.resolve(options.writeEvidencePath);
      mkdirSync(path.dirname(absOut), { recursive: true });
      writeFileSync(absOut, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    }

    return receipt;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function runCli(argv: readonly string[]): void {
  let mode: "dry-run" | "live-gad-cuttlefish" = "dry-run";
  let gadHost = DEFAULT_GAD_HOST;
  let adbSerial = REQUIRED_CUTTLEFISH_SERIAL;
  let writeEvidencePath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode" && i + 1 < argv.length) {
      const m = argv[++i];
      if (m !== "dry-run" && m !== "live-gad-cuttlefish") {
        throw new Error(`invalid --mode "${m}" (expected dry-run or live-gad-cuttlefish)`);
      }
      mode = m;
    } else if (arg === "--gad-host" && i + 1 < argv.length) {
      gadHost = argv[++i];
    } else if (arg === "--adb-serial" && i + 1 < argv.length) {
      adbSerial = argv[++i];
    } else if (arg === "--write-evidence" && i + 1 < argv.length) {
      writeEvidencePath = argv[++i];
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  const receipt = runBionicLinker64Verification({
    mode,
    gadHost,
    adbSerial,
    writeEvidencePath,
  });
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2));
}
