import hashlib, json, math, os, platform, shutil, statistics, subprocess, sys, time
from pathlib import Path

MODE = sys.argv[1]  # "gad" or "mac"
D = Path(sys.argv[2])
SRC = D / "src"
OUT = D / "out-partb"
OUT.mkdir(parents=True, exist_ok=True)
WORK = D / "work-partb"
if WORK.exists():
    shutil.rmtree(WORK)
WORK.mkdir(parents=True, exist_ok=True)
if MODE == "mac":
    os.chmod(WORK, 0o700)

CLANG = "/usr/bin/clang"
EM_DIR = SRC / "bench/embench/release-cli-suite"
REPS = 24
WARMUP = 2
PIN = ["/usr/bin/taskset", "-c", "15", "/usr/bin/nice", "-n", "19"] if MODE == "gad" else []

if MODE == "gad":
    mods = [l.strip() for l in (SRC / "seed/FULL-MANIFEST").read_text().splitlines() if l.strip() and not l.startswith("#")]
    (D / "full.kotoba").write_text("".join((SRC / m).read_text() + "\n" for m in mods))
    AMU = D / "amu-p4"
    if not AMU.exists():
        benv = {"PATH": "/nonexistent", "KEXE_STACK_BYTES": "8388608", "KEXE_CAP_RESOURCES_35": str(D),
                "KEXE_FUEL": "10000000000", "KEXE_COMMAND": "1", "KEXE_ALLOW": "35,37,38,39"}
        rb = subprocess.run(["/usr/bin/nice", "-n", "19", "/root/pr-native/amu-new", "compile", "full.kotoba",
                             "--target", "x86_64-linux", "--output", "amu-p4", "--format", "host-entry"],
                            cwd=str(D), env=benv, capture_output=True, text=True, timeout=180)
        assert rb.returncode == 0, ("build amu-p4", rb.stderr[:300])
        os.chmod(AMU, 0o755)
    AMU_CWD = str(WORK)
    AMU_ENV = None
    amu_sha = hashlib.sha256(AMU.read_bytes()).hexdigest()
else:
    AMU = D / "cli-p4/amu"
    AMU_CWD = str(D / "cli-p4")
    HOME = D / "home"
    (HOME / "Library/Caches").mkdir(parents=True, exist_ok=True)
    os.chmod(HOME, 0o700)
    AMU_ENV = {"PATH": "/usr/bin:/bin", "HOME": str(HOME), "LANG": "C"}
    amu_sha = hashlib.sha256(AMU.read_bytes()).hexdigest()

def compile_kotoba(src_path, out_path):
    if out_path.exists():
        out_path.unlink()
    if MODE == "gad":
        r = subprocess.run(["/usr/bin/nice", "-n", "19", str(AMU), "compile", str(src_path), "-o", str(out_path)],
                           cwd=str(out_path.parent), capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, (src_path, r.stderr[:300])
        os.chmod(out_path, 0o755)
    else:
        r = subprocess.run([str(AMU), "compile", str(src_path), "-o", str(out_path)],
                           cwd=AMU_CWD, env=AMU_ENV, capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, (src_path, r.stderr[:300])
        os.chmod(out_path, 0o755)

def compile_kotoba_fd3(src_text, stem):
    import re
    wd = WORK / stem
    wd.mkdir(parents=True, exist_ok=True)
    os.chmod(wd, 0o700)
    (wd / "p.kotoba").write_text(src_text)
    cc = str(D / "cli-p4/amu-full-root.macho")
    pk = str(D / "cli-p4/kotoba-packager-root.macho")
    def rfd3(exe, args):
        fd = os.open(str(wd), os.O_RDONLY | os.O_DIRECTORY)
        saved = None
        try:
            if fd != 3:
                try: saved = os.dup(3)
                except OSError: pass
                os.dup2(fd, 3)
            return subprocess.run([exe] + args, cwd=str(wd), pass_fds=(3,), capture_output=True, text=True, timeout=120)
        finally:
            if fd != 3:
                if saved is not None: os.dup2(saved, 3); os.close(saved)
                else: os.close(3)
            os.close(fd)
    r = rfd3(cc, ["compile", "p.kotoba", "--target", "aarch64-macos", "--output", "p.kseed"])
    assert r.returncode == 0, (stem, r.stderr[:250])
    r = rfd3(cc, ["extract-native", "p.kseed", "--symbol", "main", "--output", "p.raw"])
    assert r.returncode == 0, (stem, r.stderr[:250])
    off = re.search(r":offset (\d+),", r.stdout).group(1)
    r = rfd3(pk, ["p.macho", "p.raw", "amu-program", off])
    assert r.returncode == 0, (stem, r.stderr[:250])
    outp = wd / "p.macho"
    os.chmod(outp, 0o755)
    subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", "--timestamp=none", str(outp)], check=True, capture_output=True)
    return outp

load_before = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
clang_ver = subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0]
py_ver = subprocess.check_output(["/usr/bin/python3", "--version"], text=True).strip()
cpu_model = (
    next((l.split(":", 1)[1].strip() for l in Path("/proc/cpuinfo").read_text().splitlines() if l.startswith("model name")), "unknown")
    if MODE == "gad"
    else subprocess.check_output(["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
)

# ---- 1. 19 Embench kernels (clang -O2 vs af3288f2f, 24 alternating rounds) ----
manifest = json.loads((EM_DIR / "manifest.json").read_text())
emb_rows = []
for k in manifest["kernels"]:
    kid = k["id"]
    want = k["expectedOutput"]
    cbin = WORK / f"{kid}_c"
    subprocess.run([CLANG, "-O2", str(EM_DIR / k["cFile"]), "-o", str(cbin)], check=True)
    if MODE == "gad":
        kbin = WORK / f"{kid}_amu"
        compile_kotoba(EM_DIR / k["kotobaFile"], kbin)
    else:
        kbin = compile_kotoba_fd3((EM_DIR / k["kotobaFile"]).read_text(), f"emb_{kid}")
    def run_once(exe):
        t0 = time.perf_counter()
        p = subprocess.run(PIN + [str(exe)], capture_output=True, text=True, timeout=60)
        ms = (time.perf_counter() - t0) * 1000.0
        assert p.returncode == 0 and p.stdout.strip() == want, (kid, exe.name, p.returncode, repr(p.stdout[:80]), repr(p.stderr[:120]), want)
        return round(ms, 3)
    for _ in range(WARMUP):
        run_once(cbin); run_once(kbin)
    tc, ta = [], []
    for i in range(REPS):
        if i % 2 == 0:
            tc.append(run_once(cbin)); ta.append(run_once(kbin))
        else:
            ta.append(run_once(kbin)); tc.append(run_once(cbin))
    mc = round(statistics.median(tc), 3)
    ma = round(statistics.median(ta), 3)
    ratio = round(ma / mc, 3)
    emb_rows.append({
        "id": kid, "expected": want,
        "clangO2": {"p50Ms": mc, "minMs": min(tc), "maxMs": max(tc)},
        "amu": {"p50Ms": ma, "minMs": min(ta), "maxMs": max(ta)},
        "amuOverC": ratio, "cSamples": tc, "amuSamples": ta,
    })
    print(f"{MODE.upper()} EMB {kid:14s}: clang={mc:6.2f}ms  amu={ma:6.2f}ms  amu/c={ratio:.3f}x", flush=True)

gmean = round(math.exp(sum(math.log(r["amuOverC"]) for r in emb_rows) / len(emb_rows)), 4)

# ---- 2. 3 tools on 10 MB (tally, csvsum, top) vs Python and C (clang -O2) ----
td = WORK / "tools"
td.mkdir(exist_ok=True)
tally_lines = ["alpha\n", "beta\n", "gamma\n", "delta\n", "epsilon\n", "zeta\n", "eta\n", "theta\n"]
tally_data = ("".join(tally_lines) * (10_000_000 // sum(len(x) for x in tally_lines))).encode()
csv_chunk = "".join(f"k{i%100},{i*7%1000}.{i%100:02d},{i%50}\n" for i in range(1000))
csv_data = ("name,val,grp\n" + csv_chunk * (10_000_000 // len(csv_chunk))).encode()
top_chunk = "".join(f"word{i%100} item{(i*3)%100} tok{(i*7)%100}\n" for i in range(200))
top_data = (top_chunk * (10_000_000 // len(top_chunk))).encode()

TALLY_C = r"""
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
int main(void){
  size_t cap=1<<20, n=0; char *buf=malloc(cap);
  for(;;){ if(n==cap){cap*=2; buf=realloc(buf,cap);} size_t r=fread(buf+n,1,cap-n,stdin); if(!r) break; n+=r; }
  int64_t lines=0, words=0; int inside=0;
  for(size_t i=0;i<n;i++){
    unsigned char c=(unsigned char)buf[i];
    if(c==10) lines++;
    int sp=(c==32 || (c>=9 && c<=13));
    if(inside && sp) words++;
    inside=!sp;
  }
  if(inside) words++;
  printf("%lld %lld %lld\n",(long long)lines,(long long)words,(long long)n);
  return 0;
}
"""
TALLY_PY = """import sys
b = sys.stdin.buffer.read()
lines = b.count(10)
words = len(b.split())
print(lines, words, len(b))
"""
CSVSUM_C = r"""
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
int main(int argc, char **argv){
  if(argc<2) return 2;
  const char *want=argv[1];
  size_t cap=1<<20, n=0; char *buf=malloc(cap);
  for(;;){ if(n==cap){cap*=2; buf=realloc(buf,cap);} size_t r=fread(buf+n,1,cap-n,stdin); if(!r) break; n+=r; }
  size_t i=0; int col=-1, cidx=0;
  size_t hl=0; while(hl<n && buf[hl]!='\n') hl++;
  size_t p=0;
  while(p<=hl){ size_t q=p; while(q<hl && buf[q]!=',') q++;
    if(q-p==strlen(want) && memcmp(buf+p,want,q-p)==0){ col=cidx; break; }
    cidx++; p=q+1;
  }
  if(col<0) return 1;
  int64_t sum=0; i=hl+1;
  while(i<n){
    size_t j=i; while(j<n && buf[j]!='\n') j++;
    size_t s=i; int c=0;
    while(c<col && s<j){ while(s<j && buf[s]!=',') s++; s++; c++; }
    size_t e=s; while(e<j && buf[e]!=',') e++;
    if(e>s){
      int64_t neg=0, whole=0, frac=0, scale=1000000; size_t x=s;
      if(buf[x]=='-'){neg=1;x++;}
      while(x<e && buf[x]!='.'){ whole=whole*10+(buf[x]-'0'); x++; }
      if(x<e && buf[x]=='.'){ x++; while(x<e && scale>1){ frac=frac*10+(buf[x]-'0'); scale/=10; x++; } }
      int64_t v=whole*1000000+frac*scale; if(neg) v=-v; sum+=v;
    }
    i=j+1;
  }
  int64_t mag=sum<0?-sum:sum, w=mag/1000000, f=mag%1000000;
  if(sum<0) putchar('-');
  if(f==0) printf("%lld\n",(long long)w);
  else { char fb[8]; snprintf(fb,sizeof(fb),"%06lld",(long long)f); int L=6; while(L>0 && fb[L-1]=='0') fb[--L]=0; printf("%lld.%s\n",(long long)w,fb); }
  return 0;
}
"""
CSVSUM_PY = """import sys
want = sys.argv[1]
lines = sys.stdin.read().splitlines()
col = lines[0].split(",").index(want)
s = 0
for ln in lines[1:]:
    if not ln: continue
    fs = ln.split(",")
    t = fs[col].strip() if col < len(fs) else ""
    if not t: continue
    neg = t.startswith("-")
    if neg: t = t[1:]
    ps = t.split(".")
    dec = (ps[1] if len(ps) == 2 else "").ljust(6, "0")[:6]
    v = int(ps[0] + dec)
    s += -v if neg else v
mag = abs(s); w, f = divmod(mag, 1000000)
sign = "-" if s < 0 else ""
if f == 0: print(f"{sign}{w}")
else: print(f"{sign}{w}.{str(f).zfill(6).rstrip('0')}")
"""
TOP_C = r"""
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
typedef struct { char *k; long c; } E;
static int is_w(unsigned char c){ return (c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='\''||c>=128; }
static uint64_t fnv(const char *s, size_t n){ uint64_t h=1469598103934665603ULL; for(size_t i=0;i<n;i++){h^=(unsigned char)s[i]; h*=1099511628211ULL;} return h; }
static int cmp(const void *a, const void *b){ const E *x=a, *y=b; if(y->c!=x->c) return y->c>x->c?1:-1; return strcmp(x->k,y->k); }
int main(int argc, char **argv){
  int topn = argc>1?atoi(argv[1]):10;
  size_t cap=1<<20, n=0; char *buf=malloc(cap);
  for(;;){ if(n==cap){cap*=2; buf=realloc(buf,cap);} size_t r=fread(buf+n,1,cap-n,stdin); if(!r) break; n+=r; }
  size_t hcap=4096, cnt=0; E *tab=calloc(hcap,sizeof(E));
  size_t i=0;
  while(i<n){ while(i<n && !is_w((unsigned char)buf[i])) i++; size_t s=i;
    while(i<n && is_w((unsigned char)buf[i])){ if(buf[i]>='A'&&buf[i]<='Z') buf[i]+=32; i++; }
    if(i>s){ size_t ln=i-s; uint64_t h=fnv(buf+s,ln)&(hcap-1);
      while(tab[h].k && (strlen(tab[h].k)!=ln || memcmp(tab[h].k,buf+s,ln)!=0)) h=(h+1)&(hcap-1);
      if(!tab[h].k){ tab[h].k=malloc(ln+1); memcpy(tab[h].k,buf+s,ln); tab[h].k[ln]=0; cnt++; }
      tab[h].c++;
    }
  }
  E *arr=malloc(cnt*sizeof(E)); size_t m=0; for(size_t k=0;k<hcap;k++) if(tab[k].k) arr[m++]=tab[k];
  qsort(arr,m,sizeof(E),cmp);
  for(size_t k=0;k<m && (int)k<topn;k++) printf("%ld %s\n",arr[k].c,arr[k].k);
  return 0;
}
"""
TOP_PY = """import re, sys
from collections import Counter
n = int(sys.argv[1]) if len(sys.argv) > 1 else 10
c = Counter(m.group(0).lower() for m in re.finditer(r"[A-Za-z0-9'\\x80-\\xff]+", sys.stdin.read()))
for k, v in sorted(c.items(), key=lambda x: (-x[1], x[0]))[:n]:
    print(v, k)
"""

(td / "tally.c").write_text(TALLY_C)
(td / "tally.py").write_text(TALLY_PY)
(td / "csvsum.c").write_text(CSVSUM_C)
(td / "csvsum.py").write_text(CSVSUM_PY)
(td / "top.c").write_text(TOP_C)
(td / "top.py").write_text(TOP_PY)

tools_rows = {}
for tname, targs, tdata in [
    ("tally", [], tally_data),
    ("csvsum", ["val"], csv_data),
    ("top", ["5"], top_data),
]:
    cbin = td / f"{tname}_c"
    kbin = td / f"{tname}_amu"
    subprocess.run([CLANG, "-O2", str(td / f"{tname}.c"), "-o", str(cbin)], check=True)
    compile_kotoba(SRC / "examples/tools" / f"{tname}.kotoba", kbin)
    def run_t(cmd):
        ts = []; out = None
        for _ in range(5):
            t0 = time.perf_counter()
            p = subprocess.run(PIN + cmd, input=tdata, capture_output=True, timeout=120)
            ts.append(round((time.perf_counter() - t0) * 1000.0, 3))
            out = (p.returncode, p.stdout.decode("utf-8", errors="replace").strip(), p.stderr.decode("utf-8", errors="replace").strip())
        return {"p50Ms": round(statistics.median(ts), 3), "minMs": min(ts), "maxMs": max(ts), "rc": out[0], "err": out[2][:80], "samples": ts}, out
    rc_st, rc_out = run_t([str(cbin)] + targs)
    rp_st, rp_out = run_t(["/usr/bin/python3", str(td / f"{tname}.py")] + targs)
    rk_st, rk_out = run_t([str(kbin)] + targs)
    eq_c = (rk_out[0] == 0 and rk_out[1] == rc_out[1])
    eq_py = (rk_out[0] == 0 and rk_out[1] == rp_out[1])
    tools_rows[tname] = {
        "bytes": len(tdata),
        "clangO2": rc_st, "python3": rp_st, "amu": rk_st,
        "amuMatchesC": eq_c, "amuMatchesPy": eq_py,
        "amuOverC": round(rk_st["p50Ms"] / rc_st["p50Ms"], 3) if rc_st["p50Ms"] else None,
        "amuOverPy": round(rk_st["p50Ms"] / rp_st["p50Ms"], 3) if rp_st["p50Ms"] else None,
    }
    print(f"{MODE.upper()} TOOL {tname:7s} ({len(tdata)/1e6:.1f}MB): clang={rc_st['p50Ms']:6.1f}ms  py={rp_st['p50Ms']:6.1f}ms  amu={rk_st['p50Ms']:6.1f}ms  eqC={eq_c} eqPy={eq_py} rc={rk_st['rc']} err={rk_st['err']!r}", flush=True)

load_after = subprocess.check_output(["/usr/bin/uptime"], text=True).strip()
res = {
    "schema": f"amu.preview4-{MODE}-partB.v1",
    "meta": {
        "collectedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "host": platform.node(),
        "cpu": cpu_model,
        "pinning": "taskset -c 15 nice -n 19" if MODE == "gad" else "none",
        "clang": clang_ver,
        "python3": py_ver,
        "amuCommit": "af3288f2f245b60d12da20bcd8aa7de50445d1fb",
        "amuSha256": amu_sha,
        "loadBefore": load_before,
        "loadAfter": load_after,
        "repsEmbench": REPS,
        "warmup": WARMUP,
    },
    "embench19": {"geomeanAmuOverC": gmean, "kernels": emb_rows},
    "tools10mb": tools_rows,
}
dst = OUT / f"{MODE}-partB-af3288f2f.json"
dst.write_text(json.dumps(res, separators=(",", ":")) + "\n")
print(f"SAVED {MODE.upper()} PART B: {dst} {dst.stat().st_size} bytes geomean={gmean}x", flush=True)
