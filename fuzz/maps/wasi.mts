// a small wasi_snapshot_preview1 host for test programs that only write (node:wasi of Node 22 crashes at random on our Linux machine)
import { readFileSync, writeSync } from "node:fs";
let mem: any; const v = () => new DataView(mem.buffer);
class Exit { c: number; constructor(c: number) { this.c = c; } }
const none = () => 8;
const h: any = { fd_read: none, fd_pread: none, path_open: none, fd_close: none, fd_filestat_get: none, args_get: () => 0,
  args_sizes_get: (a: number, b: number) => { v().setUint32(a, 0, true); v().setUint32(b, 0, true); return 0; },
  clock_time_get: (_: number, __: bigint, p: number) => { v().setBigUint64(p, process.hrtime.bigint(), true); return 0; },
  proc_exit: (c: number) => { throw new Exit(c); },
  fd_write: (fd: number, io: number, n: number, out: number) => { let t = 0;
    for (let i = 0; i < n; i++) { const p = v().getUint32(io + 8 * i, true), l = v().getUint32(io + 8 * i + 4, true); writeSync(fd, new Uint8Array(mem.buffer, p, l)); t += l; }
    v().setUint32(out, t, true); return 0; } };
const m: any = await WebAssembly.instantiate(readFileSync(process.argv[2]), { wasi_snapshot_preview1: h });
mem = m.instance.exports.memory;
try { m.instance.exports._start(); } catch (e) { if (e instanceof Exit) process.exitCode = e.c; else throw e; }
