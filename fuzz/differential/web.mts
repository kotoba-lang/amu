// Runs one program built for wasm32-browser and js-browser and prints one JSON line per file with what it
// wrote: {file, text}. They go through the repository's own Worker host (runtime/wasm32-browser-static-host.js).
//   node fuzz/differential/web.mts FUEL FILE.wasm|FILE.js ...
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const [fuel, ...files] = process.argv.slice(2);
const host = readFileSync(resolve(import.meta.dirname, "../../runtime/wasm32-browser-static-host.js"), "utf8");
const g = globalThis as any;

function browser(msg: object): Promise<string> {
  return new Promise((done) => {
    g.self = { postMessage: (r: any) => done(`${r.stdout}${r.stderr}${r.wasmTrap ? ` host: ${r.wasmTrap}` : ""}`) };
    new Function("self", `${host.replace(/if \(typeof WorkerGlobalScope[\s\S]*$/, "")}\nkotobaWasm32BrowserStaticHost();`)(g.self);
    g.self.onmessage({ data: { fuel: Number(fuel), ...msg } });
  });
}

// node's import() does not read blob: URLs; the host makes one per module and revokes it
URL.createObjectURL = ((b: any) => `data:text/javascript;base64,${b.kotobaText}`) as any;
g.Blob = class { kotobaText: string; constructor(parts: string[]) { this.kotobaText = Buffer.from(parts.join("")).toString("base64"); } };

for (const file of files) {
  const text = await browser(file.endsWith(".js") ? { js: readFileSync(file, "utf8") } : { bytes: readFileSync(file) });
  console.log(JSON.stringify({ file, text }));
}
