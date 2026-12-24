"""Run the same random program on several systems and compare the answers (KOTOBA-1080).

  systems.py --compiler AMU [--arm-compiler AMU --arm-run CMD] [--node NODE] [--generator NAME,NAME]
             [--seed N] [--count N] [--jobs N] [--keep DIR]

Generators: fixed (small programs with known answers), mix (many types, no expected answer), loops, documents, nested, names, and
the modes of gen.py (general, vector, trap, diamond). See the top of each file.

Systems: x86_64-linux (always), aarch64-linux (with --arm-run, for example qemu-aarch64-static, or "env" on an ARM machine),
wasm32-browser and js-browser (with --node; node:wasi itself crashes at random, so wasm32-wasi is left out). An answer is a number, a stop, or a refusal by the compiler.
js-browser refuses floating point by design; that alone is not a difference. Exit 0 only when every program agreed.
"""
import argparse,collections,concurrent.futures as cf,importlib,json,os,re,shlex,subprocess,sys,tempfile
H=os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0,H)
FUEL="50000000"; GEN=("general","vector","trap","diamond")   # the modes of gen.py
A=argparse.ArgumentParser(); A.add_argument("--compiler",required=True); A.add_argument("--arm-compiler"); A.add_argument("--arm-run"); A.add_argument("--node")
A.add_argument("--generator",default="mix"); A.add_argument("--seed",type=int,default=0); A.add_argument("--count",type=int,default=100); A.add_argument("--jobs",type=int,default=4); A.add_argument("--keep")
def call(a,D,env=None,t=60):
    try: r=subprocess.run(a,cwd=D,env={"PATH":"/usr/bin:/bin","KEXE_CAP_RESOURCES_35":D,**(env or {})},capture_output=True,timeout=t)
    except subprocess.TimeoutExpired: return "timeout",""
    return r.returncode,(r.stdout+r.stderr).decode("utf8","replace")
def answer(text):
    m=re.search(r":status :ok :result (-?\d+)(?: :fuel \{:initial \d+ :remaining (\d+))?",text)
    if m: return m[1]
    if "budget/fuel" in text: return "stop: fuel"
    return "stop" if ":status :trap" in text or "KEXE_TRAP" in text else "? "+text[-160:]
def one(o,D,n,src,want=None):
    f=f"{D}/{n}"; open(f+".kotoba","w").write(src); R={}; web=[]
    T=[("x86_64-linux",o.compiler,"x86",["--format","static"])]
    if o.arm_run: T.append(("aarch64-linux",o.arm_compiler or o.compiler,"arm",["--format","static"]))
    if o.node: T+=[("wasm32-browser",o.compiler,"wasm",[]),("js-browser",o.compiler,"js",[])]
    try:
        for t,cc,x,args in T:
            c=call([os.path.abspath(cc),"compile",f+".kotoba","--target",t,"--output",f"{f}.{x}",*args],D)
            if c[0]!=0:
                if t=="js-browser" and "E7101" in c[1]: continue
                m=re.search(r"EABI .*|\bE\d+\b",c[1]); R[t]="refused "+(m[0] if m else c[1][-80:])
            elif x in("x86","arm"):
                os.chmod(f"{f}.{x}",0o755); r=call([*(shlex.split(o.arm_run) if x=="arm" else []),f"{f}.{x}"],D,{"KEXE_STRUCTURED_REPORT":"1","KEXE_FUEL":FUEL}); R[t]=answer(r[1]) if r[0]!="timeout" else "timeout"
            else: web.append((t,f"{f}.{x}"))
        if web:
            r=call([o.node,"--no-warnings",H+"/web.mts",FUEL,*[w for _,w in web]],D); got={j["file"]:j["text"] for j in map(json.loads,(l for l in r[1].splitlines() if l.startswith("{\"file")))}
            for t,w in web: R[t]=answer(got.get(w,f"host exit {r[0]} {r[1][-120:]}"))
        W=[] if want is None else ["stop" if x=="TRAP" else x for x in str(want).split(" or ")]
        ok=len(set(R.values()))==1 and (not W or next(iter(R.values())) in W)
        if W: R["expected"]=" or ".join(W)
        if not ok and o.keep: os.makedirs(o.keep,exist_ok=True); open(f"{o.keep}/{n}.kotoba","w").write(src)
        return n,ok,R
    finally:
        for x in ("kotoba","x86","arm","wasm","js"):
            if os.path.exists(f"{f}.{x}"): os.unlink(f"{f}.{x}")
def work(o):
    for g in o.generator.split(","):
        m=importlib.import_module("gen" if g in GEN else g); n=getattr(m,"count",lambda:1<<62)()
        for s in range(o.seed,min(n,o.seed+o.count)):
            r=m.prog(s,g) if g in GEN else m.prog(s); src,want=r if isinstance(r,tuple) else (r,None); yield f"{g}-{s}",src,want
def main():
    o=A.parse_args(); C=collections.Counter(); K=collections.Counter()
    with tempfile.TemporaryDirectory(prefix="amu-sys-") as D, cf.ThreadPoolExecutor(o.jobs) as ex:
        D=os.path.realpath(D)
        for n,ok,R in ex.map(lambda w:one(o,D,*w),work(o)):
            C[ok]+=1; v=next(iter(R.values())); K["number" if re.fullmatch(r"-?\d+",v) else v[:14]]+=ok
            if not ok and C[False]<=12: print("DIFFER",n,R,flush=True)
    print("answers",dict(K)); print("PASS" if not C[False] else "FAIL",C[True],"agreed,",C[False],"did not"); sys.exit(1 if C[False] else 0)
main()
