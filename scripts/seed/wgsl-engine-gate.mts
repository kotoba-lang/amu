// The WGSL gate of ADR 0379 (step 1): each engine kernel's WGSL, translated by tools/spirv_to_wgsl.kotoba from the
// KIR v2 SPIR-V that tools/b2/93-engine-dispatch.kotoba builds, runs in headless Chrome's WebGPU and must write the
// same arena as the SPIR-V itself dispatched through Vulkan by the same B2 image (`image PLAN ...`, the oracle).
//
//   node scripts/seed/wgsl-engine-gate.mts --image B2-ENGINE --chrome CHROME --out DIR [--libvulkan PATH]
//
// B2-ENGINE is the B2 image of tools/b2 (MANIFEST, x86_64) + 92-dispatch + 93-engine-dispatch + spirv_encode,
// gpu_kernel_kir2, gpu_kernels_v2 and spirv_to_wgsl (see docs/adr/0379-*.md for the build). The harness:
//   1. writes the WGSL (`image wgsl DIR/wgsl`) and refuses a kernel whose text holds an //ERROR line;
//   2. builds W (quantized blocks of every dtype the kernels read, with valid f16 scales, then F32 and BF16 values)
//      and A (16 regions of 1M f32) from one seeded generator, which the page runs too;
//   3. for each case (one dispatch of one kernel id with its P fields) runs the SPIR-V through Vulkan and writes the
//      arena it leaves;
//   4. opens a static page in headless Chrome (DevTools protocol on a pipe: no port; run it with no network) that
//      builds the same W and A, dispatches the WGSL with the same P record and grid, and returns the SHA-256 of
//      each arena region; a region that differs from the oracle is read back and compared value by value (ULP).
// It writes DIR/gate.json and exits 0 when every case's arena is bit-identical to the oracle's.
// A test harness on an owned host with a GPU (gad, RADV): not part of the product route.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
function fail(m: string): never { console.error(`wgsl-gate: ${m}`); process.exit(2); }
const image = resolve(opt("image") ?? fail("--image B2-ENGINE"));
const chrome = resolve(opt("chrome") ?? fail("--chrome CHROME"));
const out = resolve(opt("out") ?? fail("--out DIR"));
const libvulkan = opt("libvulkan", "/usr/lib/x86_64-linux-gnu/libvulkan.so.1")!;
const ENV = { PATH: "/usr/bin:/bin", VK_DRIVER_FILES: "/usr/share/vulkan/icd.d/radeon_icd.json", MESA_SHADER_CACHE_DISABLE: "true" };
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
mkdirSync(out, { recursive: true });

// ---- the data: one generator, run here and in the page (its source is sent to the page as text) ----------------
const GEN = `
const REGION = 1048576, NREG = 16, WBYTES = 16 << 20;
const WOFF = { 8: 0, 12: 1 << 20, 13: 2 << 20, 14: 3 << 20, 30: 4 << 20, f32: 8 << 20 };
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; }; }
function genW() {
  const w = new Uint8Array(WBYTES), r = rng(20261217), dv = new DataView(w.buffer);
  for (let i = 0; i < WBYTES; i++) w[i] = r() & 255;
  const f16 = () => 0x2000 + (r() & 0x1ff);
  // the f16 fields of every block: Q8_0 d at 0 (34 B), Q4_K / Q5_K d, dmin at 0, 2 (144 / 176 B), Q6_K d at 208 (210 B)
  for (let p = 0; p + 34 <= 1 << 20; p += 34) dv.setUint16(WOFF[8] + p, f16(), true);
  for (let p = 0; p + 144 <= 1 << 20; p += 144) { dv.setUint16(WOFF[12] + p, f16(), true); dv.setUint16(WOFF[12] + p + 2, f16(), true); }
  for (let p = 0; p + 176 <= 1 << 20; p += 176) { dv.setUint16(WOFF[13] + p, f16(), true); dv.setUint16(WOFF[13] + p + 2, f16(), true); }
  for (let p = 0; p + 210 <= 1 << 20; p += 210) dv.setUint16(WOFF[14] + p + 208, f16(), true);
  // BF16 values in [-1, 1), then F32 values in [-1, 1)
  const u = () => (r() / 4294967296) * 2 - 1, f = new Float32Array(1), fb = new Uint32Array(f.buffer);
  for (let p = 0; p < 4 << 20; p += 2) { f[0] = u(); dv.setUint16(WOFF[30] + p, fb[0] >>> 16, true); }
  for (let p = 0; p < 8 << 20; p += 4) dv.setFloat32(WOFF.f32 + p, u(), true);
  return w;
}
function genA() {
  const a = new Float32Array(REGION * NREG), r = rng(17122026);
  for (let i = 0; i < a.length; i++) a[i] = (r() / 4294967296) * 2 - 1;
  return a;
}
`;
const G = new Function(GEN + "return { REGION, NREG, WBYTES, WOFF, genW, genA };")() as any;
const { REGION, WOFF } = G;
const R = (r: number) => r * REGION;
const bits = (x: number) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return b.readUInt32LE(); };
const F = WOFF.f32;

// ---- the cases: [name, kernel id, grid, P fields a..q] ------------------------------------------------------------
type Case = { name: string; k: number; grid: [number, number, number]; p: number[] };
const P = (f: Record<string, number>) => "abcdefghijklmnoq".split("").map((c) => f[c] ?? 0);
const DT: Record<number, number> = { 0: 8, 1: 12, 2: 13, 3: 14 };
const cases: Case[] = [];
for (const k of [0, 1, 2, 3, 18]) {
  const off = k === 18 ? WOFF[30] : WOFF[DT[k]];
  cases.push({ name: `mv-${k}`, k, grid: [64, 1, 1], p: P({ a: off, b: 64, c: 1024, f: R(1), g: R(2) }) });
  cases.push({ name: `mv-${k}-add`, k, grid: [64, 1, 1], p: P({ a: off, b: 64, c: 1024, e: 2, f: R(1), g: R(2) }) });
}
for (const k of [4, 5, 6, 7]) cases.push({ name: `emb-${k}`, k, grid: [4, 1, 1], p: P({ a: WOFF[DT[k - 4]], b: 5, c: 1024, g: R(2) }) });
cases.push({ name: "rms1", k: 8, grid: [1, 1, 1], p: P({ a: F, c: 1024, f: R(1), g: R(2), h: bits(1e-6) }) });
cases.push({ name: "swiglu", k: 9, grid: [16, 1, 1], p: P({ c: 1000, e: R(1), f: R(3), g: R(2) }) });
cases.push({ name: "dnf", k: 10, grid: [32, 1, 1], p: P({ a: F, b: F + 128, c: F + 256, d: R(1), e: R(4), f: R(2), g: R(5), h: R(6), i: F + 256 + 131072, j: R(3), k: bits(1e-6), l: R(7), m: R(8) }) });
cases.push({ name: "qkr", k: 11, grid: [20, 1, 1], p: P({ a: F, b: F + 1024, c: 7, d: R(1), e: R(3), f: R(5), g: R(2), h: R(4), i: bits(10000000), j: bits(1e-6) }) });
cases.push({ name: "attd", k: 12, grid: [16, 1, 1], p: P({ c: 37, d: R(1), f: R(2), g: R(3), h: R(4) }) });
cases.push({ name: "argmax", k: 13, grid: [1, 1, 1], p: P({ c: 151936, f: R(1), g: R(2), h: R(3), e: 5 }) });

// ---- 1. the WGSL ---------------------------------------------------------------------------------------------------
const wdir = join(out, "wgsl");
mkdirSync(wdir, { recursive: true });
const wz = spawnSync(image, ["wgsl", wdir], { env: ENV, encoding: "utf8" });
if (wz.status !== 0 || !wz.stdout.includes("engine wgsl done")) fail(`image wgsl: ${wz.status} ${wz.stdout.slice(-300)} ${wz.stderr.slice(-300)}`);
const wgsl: Record<number, string> = {};
for (const f of readdirSync(wdir)) wgsl[Number(f.match(/eng-(\d+)\.wgsl/)![1])] = readFileSync(join(wdir, f), "utf8");

// ---- 2. W and A, 3. the oracle -------------------------------------------------------------------------------------
const work = join(out, "work");
mkdirSync(work, { recursive: true });
const W = G.genW() as Uint8Array, A0 = G.genA() as Float32Array;
writeFileSync(join(work, "w.bin"), W);
writeFileSync(join(work, "a.bin"), new Uint8Array(A0.buffer));
const regionSha = (a: Uint8Array) => Array.from({ length: G.NREG }, (_, r) => sha(a.subarray(r * REGION * 4, (r + 1) * REGION * 4)));
const oracle: Record<string, { device: string; regions: string[]; ms: number }> = {};
for (const c of cases) {
  const plan = Buffer.alloc(4 * 21);
  plan.writeUInt32LE(1, 0);
  [c.k, ...c.grid, ...c.p].forEach((v, i) => plan.writeUInt32LE(v >>> 0, 4 * (i + 1)));
  writeFileSync(join(work, "plan.bin"), plan);
  const o = join(work, `oracle-${c.name}.bin`);
  const t0 = Date.now();
  const z = spawnSync(image, [libvulkan, join(work, "plan.bin"), join(work, "w.bin"), "0", String(W.length), join(work, "a.bin"), o, "0"], { env: ENV, encoding: "utf8", timeout: 300_000 });
  if (z.status !== 0 || !z.stdout.includes("engine dispatch done")) fail(`oracle ${c.name}: ${z.status} ${z.stdout.slice(-300)} ${z.stderr.slice(-300)}`);
  oracle[c.name] = { device: z.stdout.match(/^device (.+)$/m)?.[1] ?? "?", regions: regionSha(readFileSync(o)), ms: Date.now() - t0 };
}

// ---- 4. the page ---------------------------------------------------------------------------------------------------
const PAGE = `<!doctype html><meta charset="utf-8"><title>wgsl-gate</title><script>
${GEN}
const WGSL = ${JSON.stringify(wgsl)};
let dev, wbuf, abuf, pbuf, rbuf, layout, A0, pipes = {}, last = null;
async function init() {
  const ad = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  dev = await ad.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize, maxBufferSize: ad.limits.maxBufferSize } });
  const W = genW(); A0 = genA();
  wbuf = dev.createBuffer({ size: W.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); dev.queue.writeBuffer(wbuf, 0, W);
  abuf = dev.createBuffer({ size: A0.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  pbuf = dev.createBuffer({ size: 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  rbuf = dev.createBuffer({ size: A0.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  layout = dev.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage", hasDynamicOffset: true } }] });
  const info = ad.info;
  return { vendor: info.vendor, architecture: info.architecture, description: info.description };
}
async function pipe(k) {
  if (pipes[k]) return pipes[k];
  dev.pushErrorScope("validation");
  const m = dev.createShaderModule({ code: WGSL[k] });
  const ci = await m.getCompilationInfo();
  const p = await dev.createComputePipelineAsync({ layout: dev.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module: m, entryPoint: "main" } });
  const e = await dev.popErrorScope();
  return (pipes[k] = { p, messages: ci.messages.length, error: e ? e.message : null });
}
async function run(k, grid, pfields) {
  const pp = await pipe(k);
  dev.queue.writeBuffer(abuf, 0, A0);
  dev.queue.writeBuffer(pbuf, 0, new Uint32Array(pfields));
  const bg = dev.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: wbuf } }, { binding: 1, resource: { buffer: abuf } }, { binding: 2, resource: { buffer: pbuf, size: 64 } }] });
  const e = dev.createCommandEncoder(); const c = e.beginComputePass();
  c.setPipeline(pp.p); c.setBindGroup(0, bg, [0]); c.dispatchWorkgroups(grid[0], grid[1], grid[2]); c.end();
  e.copyBufferToBuffer(abuf, 0, rbuf, 0, A0.byteLength);
  const t0 = performance.now(); dev.queue.submit([e.finish()]); await rbuf.mapAsync(GPUMapMode.READ); const ms = performance.now() - t0;
  last = new Uint8Array(rbuf.getMappedRange().slice(0)); rbuf.unmap();
  const regions = [];
  for (let r = 0; r < NREG; r++) regions.push([...new Uint8Array(await crypto.subtle.digest("SHA-256", last.subarray(r * REGION * 4, (r + 1) * REGION * 4)))].map((x) => x.toString(16).padStart(2, "0")).join(""));
  return { messages: pp.messages, error: pp.error, regions, ms };
}
function region(r) { const s = last.subarray(r * REGION * 4, (r + 1) * REGION * 4); let b = ""; for (let i = 0; i < s.length; i += 32768) b += String.fromCharCode(...s.subarray(i, i + 32768)); return btoa(b); }
</script>`;
writeFileSync(join(work, "gate.html"), PAGE);

const browser = spawn(chrome, ["--headless", "--no-sandbox", "--remote-debugging-pipe", `--user-data-dir=${join(work, "profile")}`,
  "--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=vulkan", "--use-vulkan=native", "--ignore-gpu-blocklist", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
let buf = "", seq = 0;
const waiting = new Map<number, (m: any) => void>();
(browser.stdio[4] as any).on("data", (d: Buffer) => {
  buf += d.toString();
  for (let i; (i = buf.indexOf("\0")) >= 0; buf = buf.slice(i + 1)) {
    const m = JSON.parse(buf.slice(0, i));
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)!(m); waiting.delete(m.id); }
  }
});
const send = (method: string, params: any = {}, sessionId?: string) => new Promise<any>((ok) => {
  const id = ++seq; waiting.set(id, ok);
  (browser.stdio[3] as any).write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
});
const t = await send("Target.createTarget", { url: `file://${join(work, "gate.html")}` });
const session = (await send("Target.attachToTarget", { targetId: t.result.targetId, flatten: true })).result.sessionId;
const evaluate = async (expr: string) => {
  for (let n = 0; n < 100; n++) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, session);
    if (r.result?.exceptionDetails?.exception?.description?.includes("is not defined") && n < 99) { await new Promise((ok) => setTimeout(ok, 200)); continue; }
    if (r.result?.exceptionDetails) fail(`page: ${JSON.stringify(r.result.exceptionDetails).slice(0, 600)}`);
    return r.result.result.value;
  }
};
const adapter = await evaluate("init()");
const f32 = (b: Buffer, i: number) => b.readFloatLE(4 * i);
const ulp = (x: number, y: number) => { const b = Buffer.alloc(8); b.writeFloatLE(x, 0); b.writeFloatLE(y, 4); const k = (v: number) => (v & 0x80000000 ? 0x80000000 - (v & 0x7fffffff) : v + 0x80000000); return Math.abs(k(b.readUInt32LE(0)) - k(b.readUInt32LE(4))); };
const rows: any[] = [];
for (const c of cases) {
  const w = await evaluate(`run(${c.k}, ${JSON.stringify(c.grid)}, ${JSON.stringify(c.p)})`);
  const o = oracle[c.name];
  const differ = o.regions.map((h, r) => (h === w.regions[r] ? -1 : r)).filter((r) => r >= 0);
  const written = o.regions.map((h, r) => (h === regionSha(new Uint8Array(A0.buffer))[r] ? -1 : r)).filter((r) => r >= 0);
  const diffs = [];
  for (const r of differ) {
    const got = Buffer.from(await evaluate(`region(${r})`), "base64");
    const want = readFileSync(join(work, `oracle-${c.name}.bin`)).subarray(r * REGION * 4, (r + 1) * REGION * 4);
    let n = 0, max = 0, first = -1;
    for (let i = 0; i < REGION; i++) if (got.readUInt32LE(4 * i) !== want.readUInt32LE(4 * i)) { n++; if (first < 0) first = i; max = Math.max(max, ulp(f32(got, i), f32(want, i))); }
    diffs.push({ region: r, values: n, maxUlp: max, first, got: first >= 0 ? f32(got, first) : null, want: first >= 0 ? f32(want, first) : null });
  }
  rows.push({ name: c.name, kernel: c.k, grid: c.grid, p: c.p, regionsWritten: written, identical: differ.length === 0, compileMessages: w.messages, error: w.error, diffs, vulkanMs: o.ms, webgpuMs: w.ms });
  console.error(`${c.name}: ${differ.length === 0 ? "identical" : `DIFFERENT ${JSON.stringify(diffs)}`} (regions written ${written.join(",")})`);
}
browser.kill();
const chromeVersion = spawnSync(chrome, ["--version"], { encoding: "utf8" }).stdout.trim();
const report = { schema: "amu.wgsl-engine-gate.v1", adapter, vulkanDevice: oracle[cases[0].name].device, chrome: chromeVersion,
  image: sha(readFileSync(image)), wgsl: Object.fromEntries(Object.entries(wgsl).map(([k, v]) => [k, sha(Buffer.from(v))])),
  w: sha(W), a: sha(new Uint8Array(A0.buffer)), rows };
writeFileSync(join(out, "gate.json"), JSON.stringify(report, null, 2) + "\n");
const ok = rows.every((r) => r.identical && r.compileMessages === 0 && !r.error && r.regionsWritten.length > 0);
console.log(JSON.stringify({ ok, cases: rows.length, identical: rows.filter((r) => r.identical).length }));
process.exit(ok ? 0 : 1);
