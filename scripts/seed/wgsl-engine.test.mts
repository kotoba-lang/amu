// The engine kernels' WGSL (ADR 0379): tools/spirv_to_wgsl.kotoba translates the KIR v2 SPIR-V of every engine kernel
// id (kusanagi's kernel ABI, tools/b2/93-engine-dispatch.kotoba) inside the B2 image that builds the SPIR-V.
//   x86_64-linux (bin/amu-linux-x86_64; Amu's Awai CI, job b2-route): builds the image, runs `image wgsl DIR` and
//     checks that every eng-K.wgsl holds no //ERROR line and has the bytes pinned in WGSL below (the text the gate
//     ran in Chrome: docs/evidence/wgsl-engine-gate-*/).
//   With AMU_WGSL_CHROME set to a Chrome or Chrome headless shell on a host with a Vulkan GPU (gad, RADV), it also
//     runs the gate (scripts/seed/wgsl-engine-gate.mts): every kernel's WGSL in Chrome's WebGPU writes the same
//     arena, bit for bit, as its SPIR-V dispatched through Vulkan.
//   node --no-warnings --test scripts/seed/wgsl-engine.test.mts
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..", "..");
const compiler = join(root, "bin/amu-linux-x86_64");
const linux = process.platform === "linux" && process.arch === "x64";
const skip = !linux ? "needs x86_64-linux" : existsSync(compiler) ? false : "needs bin/amu-linux-x86_64";
const chrome = process.env.AMU_WGSL_CHROME;

// engine kernel id -> [bytes, sha256] of eng-K.wgsl
export const WGSL: Record<number, [number, string]> = {
  0: [34551, "9ce89ac2e63fcd13a06748971ebc6187f8029151d3f6daa5956469d1eb6eda9e"],
  1: [34565, "99101fd7c345606f02ec2acbe60e1877b6dca31691f54f4f88a577957d76efc0"],
  2: [34565, "362d1f0f409349eb381c28ba411ea094540517ebfdf527618b9c9b738e619518"],
  3: [34567, "a5f165bda04227f87e29956f0ed354249381c506e17fa8450fb607c8c51d350c"],
  4: [134493, "dbaf3018372efe82b51394f784dc86616298d3c48b4e25b6f46574aa78ae9ed6"],
  5: [134547, "17baf93c089b66007e3e350bc21d8d56818eef2d2e9b8fc165363f9973c3418b"],
  6: [134547, "932f5ab006281bcc1a999bbf805244f4d2c1cf5ec4bb419e07dab13ace50df5a"],
  7: [134552, "c67c89fdb632f8c6167c54f5047f2b5b64637ff03da5b2fc26f28ae13eb2cddb"],
  8: [2434, "a2b0f0a44239a24af420cd9bbb977a283b0b1ed723f41e0901f9a7f14cb24f38"],
  9: [1087, "8e4452cfb2726de042c56766bd0ee6e68c544c3ff65a8acc98b1f032889b1c36"],
  10: [10159, "54809c3ae393c0676f3a512aeb0f65b04569488025ad369ae1eb28637d9b3a17"],
  11: [3481, "1e1a54228b5c95cc36ded7925dc446a7e44d9de2850fce8ce2acf6621ffd0963"],
  12: [4520, "8740d91cc69e61eb1c0fecf9202c0eae8f7b7f5b16c36c823b93b4b9e2275271"],
  13: [2599, "98ad5a36d2f94745c662e55e4b6d1974d3f531a0776f619679d70d8a7f6cb3e7"],
  18: [34565, "390e6f8e326f51bdb676cbf25c39f8c468d9938a805eb9d73193afc01ee1ebe8"],
};

/** the B2 engine unit (MANIFEST without 90-vk-probe, 92, 93, then the KIR v2 builder and the translator) as an image */
export function buildEngineImage(dir: string): string {
  const files = readFileSync(join(root, "tools/b2/MANIFEST"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"))
    .map((l) => l.replace("@ARCH@", "x86_64")).filter((f) => !f.endsWith("90-vk-probe.kotoba"))
    .concat(["tools/b2/92-dispatch.kotoba", "tools/b2/93-engine-dispatch.kotoba"]);
  const mods = ["tools/spirv_encode.kotoba", "tools/gpu_kernel_kir2.kotoba", "tools/gpu_kernels_v2.kotoba", "tools/spirv_to_wgsl.kotoba"];
  const src = join(dir, "b2-engine.kotoba"), img = join(dir, "b2-engine.elf");
  writeFileSync(src, "(ns g (:export [main]))\n" + files.map((f) => readFileSync(join(root, f), "utf8") + "\n").join("")
    + mods.map((m) => readFileSync(join(root, m), "utf8").split("\n").slice(1).join("\n") + "\n").join(""));
  const z = spawnSync(compiler, ["compile", src, "--target", "x86_64-linux", "--output", img, "--format", "b2"],
    { cwd: dir, env: { PATH: "/usr/bin:/bin", KEXE_CAP_RESOURCES_35: dir }, encoding: "utf8", timeout: 1_800_000 });
  assert.equal(z.status, 0, z.stderr);
  assert.match(z.stdout, /:format :b2/);
  chmodSync(img, 0o755);
  return img;
}

describe("engine kernels as WGSL (ADR 0379)", { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), "amu-wgsl-"));
  let img = "";

  it("image wgsl writes every engine kernel's WGSL with the pinned bytes", () => {
    img = buildEngineImage(dir);
    const out = join(dir, "wgsl");
    mkdirSync(out);
    const z = spawnSync(img, ["wgsl", out], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(z.status, 0, z.stdout + z.stderr);
    assert.match(z.stdout, /engine wgsl done/);
    for (const [k, [bytes, sum]] of Object.entries(WGSL)) {
      const t = readFileSync(join(out, `eng-${k}.wgsl`));
      assert.ok(!t.toString("utf8").includes("//ERROR"), `kernel ${k}`);
      assert.deepEqual([t.length, createHash("sha256").update(t).digest("hex")], [bytes, sum], `kernel ${k}`);
    }
  });

  it("gate: each kernel's WGSL in Chrome's WebGPU writes the SPIR-V's arena bit for bit", { skip: chrome ? false : "set AMU_WGSL_CHROME on a GPU host" }, () => {
    assert.ok(img);
    const z = spawnSync(process.execPath, ["--no-warnings", join(root, "scripts/seed/wgsl-engine-gate.mts"), "--image", img, "--chrome", chrome!, "--out", join(dir, "gate")],
      { encoding: "utf8", timeout: 1_800_000 });
    assert.equal(z.status, 0, z.stdout + z.stderr.slice(-2000));
    assert.match(z.stdout, /"ok":true/);
  });

  it("cleans up", () => rmSync(dir, { recursive: true, force: true }));
});
