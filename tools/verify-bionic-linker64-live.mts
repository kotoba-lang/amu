// Live multi-module Android 17 Bionic /system/bin/linker64 execution verifier
// for Amu-compiled interdependent ET_DYN DSOs (KOTOBA-1045 / KOTOBA-1047, Wave 6).
//
// Modes:
//   --mode dry-run               Compiles real Amu x86_64 ET_REL -> libamu_math.so (DT_VERDEF
//                                AMU_MATH_1.0 + PT_TLS GD __tls_get_addr) + libamu_app.so
//                                (DT_NEEDED libamu_math.so & libc.so + DT_VERNEED AMU_MATH_1.0)
//                                + negative-control DSOs, verifies offline without touching
//                                gad/adb. Safe for CI.
//   --mode live-gad-cuttlefish   Compiles Android NDK Bionic x86_64 multi-module + pthread TLS
//                                probe, verifies gad Cuttlefish identity (127.0.0.1:6520,
//                                vsoc_x86_64_only, Android 17), runs GNU readelf -W on both
//                                DSOs, executes probe under live /system/bin/linker64, verifies
//                                cross-DSO calls, per-thread PT_TLS isolation, libc.so PLT,
//                                /proc/self/maps W^X across both .so mappings, and live
//                                fail-closed dlopen refusals, cleans up remote dir in finally,
//                                and writes receipt.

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
  Elf64ValidationError,
  R_X86_64_DTPMOD64,
  R_X86_64_DTPOFF64,
  emitElf64EtDyn,
  parseElf64EtRel,
  resolveMultiModuleEtDynGraph,
  verifyElf64EtDyn,
} from "./elf64-et-dyn-emitter.mts";

export const REQUIRED_CUTTLEFISH_SERIAL = "127.0.0.1:6520";
export const REQUIRED_CUTTLEFISH_DEVICE = "vsoc_x86_64_only";
export const REQUIRED_ANDROID_RELEASE = "17";
export const REMOTE_VERIFY_DIR = "/data/local/tmp/amu-bionic-multimod";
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

export const AMU_MATH_KOTOBA_SOURCE = [
  "(ns amu_bionic_math (:export [math_add1 math_mul2 math_bump_shared]))",
  "(defn- cell-load-0 [] :i64 0)",
  "(defn- cell-store-0 [v :i64] :i64 0)",
  "(defn- cell-name-0-amu_math_shared [] :i64 0)",
  "(defn math_add1 [x :i64] :i64 (+ x 1))",
  "(defn math_mul2 [x :i64 y :i64] :i64 (* x y))",
  "(defn math_bump_shared [delta :i64] :i64 (cell-store-0 (+ (cell-load-0) delta)))",
  "",
].join("\n");

export const AMU_APP_KOTOBA_SOURCE = [
  "(ns amu_bionic_app (:export [app_compute app_abs_diff app_tls_read app_tls_bump app_bump_shared]))",
  "(defn- extern-math_add1 [x :i64] :i64 0)",
  "(defn- extern-math_mul2 [x :i64 y :i64] :i64 0)",
  "(defn- extern-math_bump_shared [delta :i64] :i64 0)",
  "(defn- extern-amu_tls_acc_get [] :i64 0)",
  "(defn- extern-amu_tls_acc_add [delta :i64] :i64 0)",
  "(defn- extern-llabs [x :i64] :i64 0)",
  "(defn app_compute [x :i64 y :i64] :i64 (extern-math_mul2 (extern-math_add1 x) y))",
  "(defn app_abs_diff [a :i64 b :i64] :i64 (extern-llabs (- a b)))",
  "(defn app_tls_read [] :i64 (extern-amu_tls_acc_get))",
  "(defn app_tls_bump [delta :i64] :i64 (extern-amu_tls_acc_add delta))",
  "(defn app_bump_shared [delta :i64] :i64 (extern-math_bump_shared delta))",
  "",
].join("\n");

export const BIONIC_MULTIMOD_PROBE_C_SOURCE = [
  "#include <dlfcn.h>",
  "#include <pthread.h>",
  "#include <stdint.h>",
  "#include <stdio.h>",
  "#include <stdlib.h>",
  "#include <string.h>",
  "",
  "typedef int64_t (*fn0_t)(void);",
  "typedef int64_t (*fn1_t)(int64_t);",
  "typedef int64_t (*fn2_t)(int64_t, int64_t);",
  "",
  "static fn0_t g_tls_read = NULL;",
  "static fn1_t g_tls_bump = NULL;",
  "",
  "typedef struct {",
  "  int64_t delta1;",
  "  int64_t delta2;",
  "  int64_t initial_val;",
  "  int64_t after1_val;",
  "  int64_t after2_val;",
  "} tls_worker_ctx_t;",
  "",
  "static void *tls_worker(void *arg) {",
  "  tls_worker_ctx_t *c = (tls_worker_ctx_t *)arg;",
  "  c->initial_val = g_tls_read();",
  "  c->after1_val = g_tls_bump(c->delta1);",
  "  c->after2_val = g_tls_bump(c->delta2);",
  "  return NULL;",
  "}",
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
  "typedef struct {",
  "  int segments;",
  "  int has_ro;",
  "  int has_rx;",
  "  int has_rw;",
  "  int rwx_count;",
  "} map_audit_t;",
  "",
  "static void audit_maps(const char *soname, map_audit_t *out, int *linker64_seen) {",
  "  memset(out, 0, sizeof(*out));",
  "  FILE *mf = fopen(\"/proc/self/maps\", \"r\");",
  "  if (mf == NULL) return;",
  "  char line[1024];",
  "  while (fgets(line, sizeof(line), mf) != NULL) {",
  "    if (strstr(line, \"linker64\") != NULL) *linker64_seen = 1;",
  "    if (strstr(line, soname) != NULL) {",
  "      out->segments++;",
  "      if (strstr(line, \" r--p \") != NULL) out->has_ro = 1;",
  "      if (strstr(line, \" r-xp \") != NULL) out->has_rx = 1;",
  "      if (strstr(line, \" rw-p \") != NULL) out->has_rw = 1;",
  "      if (strstr(line, \" rwxp \") != NULL || strstr(line, \" rwx\") != NULL) out->rwx_count++;",
  "    }",
  "  }",
  "  fclose(mf);",
  "}",
  "",
  "static void print_json_str(const char *s) {",
  "  if (s == NULL) {",
  "    fputs(\"null\", stdout);",
  "    return;",
  "  }",
  "  putchar('\"');",
  "  for (const unsigned char *p = (const unsigned char *)s; *p != 0; p++) {",
  "    if (*p == '\"' || *p == '\\\\') {",
  "      putchar('\\\\');",
  "      putchar((int)*p);",
  "    } else if (*p == '\\n') {",
  "      fputs(\"\\\\n\", stdout);",
  "    } else if (*p == '\\r') {",
  "      fputs(\"\\\\r\", stdout);",
  "    } else if (*p < 0x20) {",
  "      putchar(' ');",
  "    } else {",
  "      putchar((int)*p);",
  "    }",
  "  }",
  "  putchar('\"');",
  "}",
  "",
  "int main(void) {",
  "  (void)dlerror();",
  "  void *h_app = dlopen(\"libamu_app.so\", RTLD_NOW | RTLD_LOCAL);",
  "  const char *open_err = dlerror();",
  "  if (h_app == NULL || open_err != NULL) {",
  "    fprintf(stderr, \"dlopen_failed:%s\\n\", open_err ? open_err : \"null\");",
  "    return 1;",
  "  }",
  "",
  "  fn2_t app_compute = (fn2_t)must_sym(h_app, \"app_compute\");",
  "  fn2_t app_abs_diff = (fn2_t)must_sym(h_app, \"app_abs_diff\");",
  "  fn0_t app_tls_read = (fn0_t)must_sym(h_app, \"app_tls_read\");",
  "  fn1_t app_tls_bump = (fn1_t)must_sym(h_app, \"app_tls_bump\");",
  "  fn1_t app_bump_shared = (fn1_t)must_sym(h_app, \"app_bump_shared\");",
  "  g_tls_read = app_tls_read;",
  "  g_tls_bump = app_tls_bump;",
  "",
  "  int64_t r_compute = app_compute(13, 3);",
  "  int64_t r_abs_diff = app_abs_diff(100, 1437);",
  "  int64_t r_shared_1 = app_bump_shared(17);",
  "  int64_t r_shared_2 = app_bump_shared(25);",
  "",
  "  int64_t tls_main_init = app_tls_read();",
  "  int64_t tls_main_b1 = app_tls_bump(7);",
  "  int64_t tls_main_b2 = app_tls_bump(5);",
  "",
  "  tls_worker_ctx_t w1 = { 1000, 23, -1, -1, -1 };",
  "  tls_worker_ctx_t w2 = { -50, -8, -1, -1, -1 };",
  "  pthread_t t1, t2;",
  "  if (pthread_create(&t1, NULL, tls_worker, &w1) != 0 || pthread_join(t1, NULL) != 0) return 4;",
  "  if (pthread_create(&t2, NULL, tls_worker, &w2) != 0 || pthread_join(t2, NULL) != 0) return 5;",
  "  int64_t tls_main_after_threads = app_tls_read();",
  "",
  "  map_audit_t app_maps, math_maps;",
  "  int linker64_seen = 0;",
  "  audit_maps(\"libamu_app.so\", &app_maps, &linker64_seen);",
  "  audit_maps(\"libamu_math.so\", &math_maps, &linker64_seen);",
  "",
  "  int close_rc = dlclose(h_app);",
  "",
  "  /* Live fail-closed negative controls on Bionic linker64 */",
  "  (void)dlerror();",
  "  void *h_badver = dlopen(\"libamu_app_badver.so\", RTLD_NOW | RTLD_LOCAL);",
  "  const char *raw_badver_err = dlerror();",
  "  char badver_err[256] = {0};",
  "  if (raw_badver_err != NULL) snprintf(badver_err, sizeof(badver_err), \"%s\", raw_badver_err);",
  "  int badver_rejected = (h_badver == NULL && badver_err[0] != 0);",
  "  if (h_badver != NULL) dlclose(h_badver);",
  "",
  "  (void)dlerror();",
  "  void *h_missing = dlopen(\"libamu_app_missingdep.so\", RTLD_NOW | RTLD_LOCAL);",
  "  const char *raw_missing_err = dlerror();",
  "  char missing_err[256] = {0};",
  "  if (raw_missing_err != NULL) snprintf(missing_err, sizeof(missing_err), \"%s\", raw_missing_err);",
  "  int missing_rejected = (h_missing == NULL && missing_err[0] != 0);",
  "  if (h_missing != NULL) dlclose(h_missing);",
  "",
  "  int ok = (r_compute == 42) && (r_abs_diff == 1337) &&",
  "           (r_shared_1 == 17) && (r_shared_2 == 42) &&",
  "           (tls_main_init == 100) && (tls_main_b1 == 107) && (tls_main_b2 == 112) &&",
  "           (w1.initial_val == 100) && (w1.after1_val == 1100) && (w1.after2_val == 1123) &&",
  "           (w2.initial_val == 100) && (w2.after1_val == 50) && (w2.after2_val == 42) &&",
  "           (tls_main_after_threads == 112) &&",
  "           (app_maps.segments >= 3) && app_maps.has_ro && app_maps.has_rx && app_maps.has_rw && (app_maps.rwx_count == 0) &&",
  "           (math_maps.segments >= 3) && math_maps.has_ro && math_maps.has_rx && math_maps.has_rw && (math_maps.rwx_count == 0) &&",
  "           (linker64_seen == 1) && (close_rc == 0) &&",
  "           badver_rejected && missing_rejected;",
  "",
  "  printf(\"{\\\"ok\\\":%s,\\\"dlerror\\\":null,\\\"app_compute_13_3\\\":%lld,\\\"app_abs_diff_100_1437\\\":%lld,\"",
  "         \"\\\"app_bump_shared_17\\\":%lld,\\\"app_bump_shared_25\\\":%lld,\"",
  "         \"\\\"tls\\\":{\\\"mainInit\\\":%lld,\\\"mainBump1\\\":%lld,\\\"mainBump2\\\":%lld,\"",
  "         \"\\\"threadAInit\\\":%lld,\\\"threadABump1\\\":%lld,\\\"threadABump2\\\":%lld,\"",
  "         \"\\\"threadBInit\\\":%lld,\\\"threadBBump1\\\":%lld,\\\"threadBBump2\\\":%lld,\"",
  "         \"\\\"mainAfterJoin\\\":%lld},\"",
  "         \"\\\"maps\\\":{\\\"app\\\":{\\\"segments\\\":%d,\\\"hasRo\\\":%s,\\\"hasRx\\\":%s,\\\"hasRw\\\":%s,\\\"rwxViolations\\\":%d},\"",
  "         \"\\\"math\\\":{\\\"segments\\\":%d,\\\"hasRo\\\":%s,\\\"hasRx\\\":%s,\\\"hasRw\\\":%s,\\\"rwxViolations\\\":%d},\"",
  "         \"\\\"linker64Mapped\\\":%s},\"",
  "         \"\\\"dlcloseRc\\\":%d,\"",
  "         \"\\\"negativeControls\\\":{\\\"badVersionRejected\\\":%s,\\\"badVersionDlerror\\\":\",",
  "         ok ? \"true\" : \"false\",",
  "         (long long)r_compute, (long long)r_abs_diff,",
  "         (long long)r_shared_1, (long long)r_shared_2,",
  "         (long long)tls_main_init, (long long)tls_main_b1, (long long)tls_main_b2,",
  "         (long long)w1.initial_val, (long long)w1.after1_val, (long long)w1.after2_val,",
  "         (long long)w2.initial_val, (long long)w2.after1_val, (long long)w2.after2_val,",
  "         (long long)tls_main_after_threads,",
  "         app_maps.segments, app_maps.has_ro ? \"true\" : \"false\", app_maps.has_rx ? \"true\" : \"false\",",
  "         app_maps.has_rw ? \"true\" : \"false\", app_maps.rwx_count,",
  "         math_maps.segments, math_maps.has_ro ? \"true\" : \"false\", math_maps.has_rx ? \"true\" : \"false\",",
  "         math_maps.has_rw ? \"true\" : \"false\", math_maps.rwx_count,",
  "         linker64_seen ? \"true\" : \"false\", close_rc,",
  "         badver_rejected ? \"true\" : \"false\");",
  "  print_json_str(badver_err);",
  "  printf(\",\\\"missingDepRejected\\\":%s,\\\"missingDepDlerror\\\":\", missing_rejected ? \"true\" : \"false\");",
  "  print_json_str(missing_err);",
  "  printf(\"}}\\n\");",
  "  return ok ? 0 : 3;",
  "}",
  "",
].join("\n");

export interface SoMapAudit {
  readonly segments: number;
  readonly hasRo: boolean;
  readonly hasRx: boolean;
  readonly hasRw: boolean;
  readonly rwxViolations: number;
}

export interface MultiModProbeExecutionPayload {
  readonly ok: boolean;
  readonly dlerror: string | null;
  readonly app_compute_13_3: number;
  readonly app_abs_diff_100_1437: number;
  readonly app_bump_shared_17: number;
  readonly app_bump_shared_25: number;
  readonly tls: {
    readonly mainInit: number;
    readonly mainBump1: number;
    readonly mainBump2: number;
    readonly threadAInit: number;
    readonly threadABump1: number;
    readonly threadABump2: number;
    readonly threadBInit: number;
    readonly threadBBump1: number;
    readonly threadBBump2: number;
    readonly mainAfterJoin: number;
  };
  readonly maps: {
    readonly app: SoMapAudit;
    readonly math: SoMapAudit;
    readonly linker64Mapped: boolean;
  };
  readonly dlcloseRc: number;
  readonly negativeControls: {
    readonly badVersionRejected: boolean;
    readonly badVersionDlerror: string;
    readonly missingDepRejected: boolean;
    readonly missingDepDlerror: string;
  };
}

export interface EmittedDsoArtifactSummary {
  readonly soname: string;
  readonly etRelBytes: number;
  readonly etRelSha256: string;
  readonly etDynBytes: number;
  readonly etDynSha256: string;
  readonly needed: readonly string[];
  readonly exports: readonly string[];
  readonly imports: readonly string[];
  readonly hasPtTls: boolean;
  readonly hasGdTlsRelocs: boolean;
  readonly verdef: readonly string[];
  readonly verneed: readonly { readonly library: string; readonly versions: readonly string[] }[];
  readonly hasEhFrame: boolean;
  readonly hasDwarfV4: boolean;
  readonly wxViolations: 0;
  readonly textRelocations: 0;
}

export interface BionicMultiModVerificationReceipt {
  readonly schema: "amu.bionic.linker64.multimod.v1";
  readonly mode: "dry-run" | "live-gad-cuttlefish";
  readonly verifiedAtUtc: string;
  readonly status: "passed";
  readonly hardwareValidationSignoff: 0;
  readonly compiler: {
    readonly path: string;
    readonly sha256: string;
    readonly target: "x86_64-aiueos-kernel-v1";
  };
  readonly modules: {
    readonly math: EmittedDsoArtifactSummary;
    readonly app: EmittedDsoArtifactSummary;
  };
  readonly offlineGraphResolution: {
    readonly ok: true;
    readonly internalBindingCount: number;
    readonly externalSystemBindings: readonly { readonly consumerSoname: string; readonly symbol: string }[];
    readonly negativeBadVerCode: string;
    readonly negativeMissingDepCode: string;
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
    readonly readelfMathChecked: boolean;
    readonly readelfAppChecked: boolean;
    readonly probeResult: MultiModProbeExecutionPayload;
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

function compileAmuX64Object(
  workDir: string,
  baseName: string,
  source: string,
): {
  readonly compilerPath: string;
  readonly compilerSha256: string;
  readonly objectBytes: Buffer;
} {
  const compiler = resolveNativeAmuCompiler();
  const srcName = `${baseName}.kotoba`;
  const objName = `${baseName}.o`;
  writeFileSync(path.join(workDir, srcName), source, "utf8");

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
  const cPath = path.join(workDir, "amu_bionic_multimod_probe.c");
  const outPath = path.join(workDir, "amu_bionic_multimod_probe");
  writeFileSync(cPath, BIONIC_MULTIMOD_PROBE_C_SOURCE, "utf8");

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

function assertMapAudit(name: string, audit: SoMapAudit): void {
  if (
    audit.segments < 3 ||
    !audit.hasRo ||
    !audit.hasRx ||
    !audit.hasRw ||
    audit.rwxViolations !== 0
  ) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `/proc/self/maps W^X invariant failed for ${name}: ${JSON.stringify(audit)}`,
    );
  }
}

export function validateProbePayload(payload: MultiModProbeExecutionPayload): void {
  if (!payload.ok || payload.dlerror !== null) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `Bionic probe reported failure: ${JSON.stringify(payload)}`,
    );
  }
  if (payload.app_compute_13_3 !== 42) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `app_compute(13,3) expected 42, got ${payload.app_compute_13_3}`,
    );
  }
  if (payload.app_abs_diff_100_1437 !== 1337) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `app_abs_diff(100,1437) expected 1337, got ${payload.app_abs_diff_100_1437}`,
    );
  }
  if (payload.app_bump_shared_17 !== 17 || payload.app_bump_shared_25 !== 42) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `cross-DSO stateful cell mismatch: step1=${payload.app_bump_shared_17}, step2=${payload.app_bump_shared_25}`,
    );
  }
  const t = payload.tls;
  if (
    t.mainInit !== 100 ||
    t.mainBump1 !== 107 ||
    t.mainBump2 !== 112 ||
    t.threadAInit !== 100 ||
    t.threadABump1 !== 1100 ||
    t.threadABump2 !== 1123 ||
    t.threadBInit !== 100 ||
    t.threadBBump1 !== 50 ||
    t.threadBBump2 !== 42 ||
    t.mainAfterJoin !== 112
  ) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `PT_TLS per-thread isolation assertion failed: ${JSON.stringify(t)}`,
    );
  }
  assertMapAudit("libamu_app.so", payload.maps.app);
  assertMapAudit("libamu_math.so", payload.maps.math);
  if (!payload.maps.linker64Mapped) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      "linker64 mapping missing from /proc/self/maps",
    );
  }
  if (payload.dlcloseRc !== 0) {
    throw new BionicVerifyError("EBIONIC_PROBE_ASSERTION_FAILED", `dlclose returned ${payload.dlcloseRc}`);
  }
  if (
    !payload.negativeControls.badVersionRejected ||
    !payload.negativeControls.badVersionDlerror ||
    !payload.negativeControls.missingDepRejected ||
    !payload.negativeControls.missingDepDlerror
  ) {
    throw new BionicVerifyError(
      "EBIONIC_PROBE_ASSERTION_FAILED",
      `live negative control(s) failed to fail-closed: ${JSON.stringify(payload.negativeControls)}`,
    );
  }
}

export interface RunBionicVerifierOptions {
  readonly mode: "dry-run" | "live-gad-cuttlefish";
  readonly gadHost?: string;
  readonly adbSerial?: string;
  readonly writeEvidencePath?: string;
}

function summarizeDsoArtifact(
  etRelBytes: Buffer,
  etDynBytes: Buffer,
  verified: ReturnType<typeof verifyElf64EtDyn>,
): EmittedDsoArtifactSummary {
  return {
    soname: verified.soname,
    etRelBytes: etRelBytes.length,
    etRelSha256: sha256Hex(etRelBytes),
    etDynBytes: etDynBytes.length,
    etDynSha256: sha256Hex(etDynBytes),
    needed: [...verified.needed],
    exports: verified.exportedSymbols.map((s) => s.name).sort(),
    imports: verified.importedSymbols.map((s) => s.name).sort(),
    hasPtTls: verified.tlsSegment !== null,
    hasGdTlsRelocs:
      verified.relaDyn.some((r) => r.type === R_X86_64_DTPMOD64) &&
      verified.relaDyn.some((r) => r.type === R_X86_64_DTPOFF64),
    verdef: (verified.versioning?.verdefs ?? []).filter((v) => v.index > 1).map((v) => v.name),
    verneed: (verified.versioning?.verneeds ?? []).map((vn) => ({
      library: vn.library,
      versions: vn.entries.map((e) => e.name),
    })),
    hasEhFrame: verified.ehFrame !== null,
    hasDwarfV4: verified.dwarf !== null && verified.dwarf.version === 4,
    wxViolations: verified.wxViolations,
    textRelocations: verified.textRelocations,
  };
}

export function runBionicLinker64Verification(
  options: RunBionicVerifierOptions,
): BionicMultiModVerificationReceipt {
  const workDir = mkdtempSync(path.join(os.tmpdir(), "amu-bionic-multimod-"));
  try {
    // 1. Compile TWO real Amu x86_64-aiueos-kernel-v1 ET_REL objects
    const mathCompiled = compileAmuX64Object(workDir, "amu_bionic_math", AMU_MATH_KOTOBA_SOURCE);
    const appCompiled = compileAmuX64Object(workDir, "amu_bionic_app", AMU_APP_KOTOBA_SOURCE);

    // 2. Emit interdependent ET_DYN DSOs + live negative controls
    const tlsSeed = Buffer.alloc(8);
    tlsSeed.writeBigInt64LE(100n, 0);

    const mathSo = emitElf64EtDyn(mathCompiled.objectBytes, {
      soname: "libamu_math.so",
      needed: ["libc.so"],
      tls: {
        tdata: tlsSeed,
        tbssSize: 24,
        align: 16,
        symbols: [{ name: "amu_tls_acc", offset: 0n, size: 8n }],
        gdI64Accessors: [
          { tlsSymbol: "amu_tls_acc", getName: "amu_tls_acc_get", addName: "amu_tls_acc_add" },
        ],
      },
      symbolVersioning: { versionName: "AMU_MATH_1.0" },
      emitEhFrame: true,
      emitDwarf: { sourceFile: "amu_bionic_math.kotoba" },
    });

    const appSo = emitElf64EtDyn(appCompiled.objectBytes, {
      soname: "libamu_app.so",
      needed: ["libamu_math.so", "libc.so"],
      symbolVersioning: {
        versionName: "AMU_APP_1.0",
        neededVersions: [
          {
            library: "libamu_math.so",
            versions: ["AMU_MATH_1.0"],
            symbols: {
              math_add1: "AMU_MATH_1.0",
              math_mul2: "AMU_MATH_1.0",
              math_bump_shared: "AMU_MATH_1.0",
              amu_tls_acc_get: "AMU_MATH_1.0",
              amu_tls_acc_add: "AMU_MATH_1.0",
            },
          },
        ],
      },
      emitEhFrame: true,
      emitDwarf: { sourceFile: "amu_bionic_app.kotoba" },
    });

    const appBadVerSo = emitElf64EtDyn(appCompiled.objectBytes, {
      soname: "libamu_app_badver.so",
      needed: ["libamu_math.so", "libc.so"],
      symbolVersioning: {
        versionName: "AMU_APP_1.0",
        neededVersions: [
          {
            library: "libamu_math.so",
            versions: ["AMU_MATH_9.9"],
            symbols: {
              math_add1: "AMU_MATH_9.9",
              math_mul2: "AMU_MATH_9.9",
              math_bump_shared: "AMU_MATH_9.9",
              amu_tls_acc_get: "AMU_MATH_9.9",
              amu_tls_acc_add: "AMU_MATH_9.9",
            },
          },
        ],
      },
    });

    const appMissingDepSo = emitElf64EtDyn(appCompiled.objectBytes, {
      soname: "libamu_app_missingdep.so",
      needed: ["libamu_nonexistent_dep.so", "libc.so"],
    });

    const mathVerified = verifyElf64EtDyn(mathSo.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_math.so",
      requirePlt: true,
      requireRelro: true,
      requireTls: true,
      requireVersioning: true,
      requireEhFrame: true,
      requireDwarf: true,
    });
    const appVerified = verifyElf64EtDyn(appSo.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_app.so",
      requirePlt: true,
      requireRelro: true,
      requireVersioning: true,
      requireEhFrame: true,
      requireDwarf: true,
    });
    verifyElf64EtDyn(appBadVerSo.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_app_badver.so",
      requirePlt: true,
      requireRelro: true,
      requireVersioning: true,
    });
    verifyElf64EtDyn(appMissingDepSo.bytes, {
      expectedMachine: EM_X86_64,
      expectedSoname: "libamu_app_missingdep.so",
      requirePlt: true,
      requireRelro: true,
    });

    // Offline multi-module resolution + fail-closed negative control verification
    const graphReport = resolveMultiModuleEtDynGraph([mathSo.bytes, appSo.bytes]);
    let negativeBadVerCode = "";
    try {
      resolveMultiModuleEtDynGraph([mathSo.bytes, appBadVerSo.bytes]);
    } catch (err) {
      if (err instanceof Elf64ValidationError) negativeBadVerCode = err.code;
    }
    if (negativeBadVerCode !== "EELF_INVALID_VERSIONING") {
      throw new BionicVerifyError(
        "EBIONIC_PROBE_ASSERTION_FAILED",
        `expected EELF_INVALID_VERSIONING for badver DSO, got "${negativeBadVerCode}"`,
      );
    }
    let negativeMissingDepCode = "";
    try {
      resolveMultiModuleEtDynGraph([mathSo.bytes, appMissingDepSo.bytes]);
    } catch (err) {
      if (err instanceof Elf64ValidationError) negativeMissingDepCode = err.code;
    }
    if (negativeMissingDepCode !== "EELF_INVALID_DYNAMIC") {
      throw new BionicVerifyError(
        "EBIONIC_PROBE_ASSERTION_FAILED",
        `expected EELF_INVALID_DYNAMIC for missingdep DSO, got "${negativeMissingDepCode}"`,
      );
    }

    const mathPath = path.join(workDir, "libamu_math.so");
    const appPath = path.join(workDir, "libamu_app.so");
    const badVerPath = path.join(workDir, "libamu_app_badver.so");
    const missingDepPath = path.join(workDir, "libamu_app_missingdep.so");
    writeFileSync(mathPath, mathSo.bytes);
    writeFileSync(appPath, appSo.bytes);
    writeFileSync(badVerPath, appBadVerSo.bytes);
    writeFileSync(missingDepPath, appMissingDepSo.bytes);

    // 3. Compile Android 17 Bionic x86_64 probe executable (if NDK toolchain present)
    const probeToolchain = resolveAndroidX64ProbeCompiler();
    const probeCompiled = compileBionicProbeBinary(workDir, probeToolchain);

    let liveExecution: BionicMultiModVerificationReceipt["liveExecution"] = null;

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

      const gadStageDir = `/tmp/amu-bionic-multimod-${Date.now()}-${process.pid}`;
      let cleanedUp = false;
      let readelfMathChecked = false;
      let readelfAppChecked = false;
      let probeResult: MultiModProbeExecutionPayload;

      try {
        sshGad(gadHost, `mkdir -p ${gadStageDir}`);
        scpToGad(
          gadHost,
          [mathPath, appPath, badVerPath, missingDepPath, probeCompiled.probePath],
          gadStageDir,
        );

        const mathReadelf = sshGad(
          gadHost,
          `readelf -W -S -l -V -d -r -wi -wf ${gadStageDir}/libamu_math.so`,
        );
        if (
          !mathReadelf.includes("TLS") ||
          !mathReadelf.includes("GNU_RELRO") ||
          !mathReadelf.includes("AMU_MATH_1.0") ||
          !mathReadelf.includes("DW_TAG_compile_unit") ||
          !mathReadelf.includes("R_X86_64_DTPMOD64") ||
          !mathReadelf.includes("R_X86_64_DTPOFF64") ||
          !mathReadelf.includes("R_X86_64_JUMP_SLOT") ||
          !mathReadelf.includes("__tls_get_addr")
        ) {
          throw new BionicVerifyError(
            "EBIONIC_PROBE_ASSERTION_FAILED",
            "gad readelf inspection on libamu_math.so missing required TLS/RELRO/VERDEF/DTPMOD64/DTPOFF64/__tls_get_addr",
          );
        }
        readelfMathChecked = true;

        const appReadelf = sshGad(
          gadHost,
          `readelf -W -S -l -V -d -r -wi -wf ${gadStageDir}/libamu_app.so`,
        );
        if (
          !appReadelf.includes("GNU_RELRO") ||
          !appReadelf.includes("libamu_math.so") ||
          !appReadelf.includes("AMU_MATH_1.0") ||
          !appReadelf.includes("AMU_APP_1.0") ||
          !appReadelf.includes("DW_TAG_compile_unit") ||
          !appReadelf.includes("R_X86_64_JUMP_SLOT") ||
          !appReadelf.includes("llabs") ||
          !appReadelf.includes("math_add1")
        ) {
          throw new BionicVerifyError(
            "EBIONIC_PROBE_ASSERTION_FAILED",
            "gad readelf inspection on libamu_app.so missing required NEEDED/RELRO/VERNEED/JUMP_SLOT(math_add1,llabs)",
          );
        }
        readelfAppChecked = true;

        // Push to /data/local/tmp/amu-bionic-multimod/ and run under live Android 17 /system/bin/linker64
        sshGad(
          gadHost,
          [
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "rm -rf ${REMOTE_VERIFY_DIR} && mkdir -p ${REMOTE_VERIFY_DIR}"`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/libamu_math.so ${REMOTE_VERIFY_DIR}/libamu_math.so`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/libamu_app.so ${REMOTE_VERIFY_DIR}/libamu_app.so`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/libamu_app_badver.so ${REMOTE_VERIFY_DIR}/libamu_app_badver.so`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/libamu_app_missingdep.so ${REMOTE_VERIFY_DIR}/libamu_app_missingdep.so`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} push ${gadStageDir}/amu_bionic_multimod_probe ${REMOTE_VERIFY_DIR}/amu_bionic_multimod_probe`,
            `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "chmod 0755 ${REMOTE_VERIFY_DIR}/amu_bionic_multimod_probe ${REMOTE_VERIFY_DIR}/libamu_math.so ${REMOTE_VERIFY_DIR}/libamu_app.so ${REMOTE_VERIFY_DIR}/libamu_app_badver.so ${REMOTE_VERIFY_DIR}/libamu_app_missingdep.so"`,
          ].join(" && "),
        );

        const execOut = sshGad(
          gadHost,
          `adb -s ${REQUIRED_CUTTLEFISH_SERIAL} shell "LD_LIBRARY_PATH=${REMOTE_VERIFY_DIR} ${REMOTE_VERIFY_DIR}/amu_bionic_multimod_probe"`,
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
        probeResult = JSON.parse(jsonLine) as MultiModProbeExecutionPayload;
        validateProbePayload(probeResult);
      } finally {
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
        readelfMathChecked,
        readelfAppChecked,
        probeResult,
      };
    }

    const receipt: BionicMultiModVerificationReceipt = {
      schema: "amu.bionic.linker64.multimod.v1",
      mode: options.mode,
      verifiedAtUtc: new Date().toISOString(),
      status: "passed",
      hardwareValidationSignoff: 0,
      compiler: {
        path: mathCompiled.compilerPath,
        sha256: mathCompiled.compilerSha256,
        target: "x86_64-aiueos-kernel-v1",
      },
      modules: {
        math: summarizeDsoArtifact(mathCompiled.objectBytes, mathSo.bytes, mathVerified),
        app: summarizeDsoArtifact(appCompiled.objectBytes, appSo.bytes, appVerified),
      },
      offlineGraphResolution: {
        ok: true,
        internalBindingCount: graphReport.bindings.length,
        externalSystemBindings: graphReport.externalSystemBindings.map((b) => ({
          consumerSoname: b.consumerSoname,
          symbol: b.symbol,
        })),
        negativeBadVerCode,
        negativeMissingDepCode,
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
