// Runs a program that `amu compile FILE --target wasm32-wasi` made, with Node 24 or newer: node run.mts hello.wasm [ARG...]
// Node 22 needs one flag more, because it can crash while a Wasm program prints: node --no-turbo-fast-api-calls run.mts hello.wasm
import { readFileSync } from "node:fs";
import { WASI } from "node:wasi";

const [file, ...args] = process.argv.slice(2);
const wasi = new WASI({ version: "preview1", args: [file, ...args] });
const { instance } = await WebAssembly.instantiate(readFileSync(file), wasi.getImportObject() as WebAssembly.Imports);
process.exitCode = wasi.start(instance);
