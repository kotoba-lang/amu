import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { SPEC_CLAUSES } from "./spec-clauses.mts";

const at = (p: string): URL => new URL(`../${p}`, import.meta.url);
const read = (p: string): string => readFileSync(at(p), "utf8");
const words = (s: string): string => s.replace(/\s+/g, " ");

for (const c of SPEC_CLAUSES) test(`spec clause ${c.id}`, () => {
  assert.ok(words(read(c.spec)).includes(words(c.says)), `${c.spec} no longer says: ${c.says}`);
  for (const { path, has = [], lacks = [] } of c.code) {
    const code = read(path);
    for (const t of has) assert.ok(code.includes(t), `${path} no longer has: ${t}; compare ${c.spec}`);
    for (const t of lacks) assert.ok(!code.includes(t), `${path} now has: ${t}; correct ${c.spec}`);
  }
  for (const p of c.gone ?? []) assert.ok(!existsSync(at(p)), `${p} exists; correct ${c.spec}`);
});
