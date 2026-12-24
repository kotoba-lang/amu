"""Compile random programs, run them, and compare each result with the evaluator in gen.py (amu#2002).

  run.py --compiler AMU --target x86_64-linux|aarch64-linux|macos|macos-code [--mode general,vector,trap,diamond,fold]
         [--seed N] [--count N] [--jobs N] [--seconds N] [--fuel] [--keep DIR] [--cases DIR]

Exit 0 only when every program compiled and agreed. A program that is refused, does not agree or is not reached within
--seconds is a failure: a short run must not look like a full one. --fuel (x86-64) reruns each program with exactly the
fuel it used, which must succeed, and with one unit less, which must stop on the fuel limit. --cases also runs every
DIR/*.kotoba, whose first line is `;; expect: N`. aarch64-linux programs run under qemu-aarch64-static on another machine.
macos-code takes the ARM64 code that a Linux compiler writes for macOS and runs it on Linux, without the macOS runtime.
A case that needs more of that runtime than a64box.py has (such as maps) is listed as not-run-here.
aarch64-linux and macOS do not share an emitter: only macos and macos-code run the code of seed/41-a64gen.kotoba.
"""
import argparse,collections,concurrent.futures as cf,os,platform,re,signal,struct,subprocess,sys,tempfile,time
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import a64box,fold,gen
A=argparse.ArgumentParser(); A.add_argument("--compiler",required=True); A.add_argument("--target",required=True,choices=["x86_64-linux","aarch64-linux","macos","macos-code"])
A.add_argument("--mode",default="general,vector,trap,diamond"); A.add_argument("--seed",type=int,default=0); A.add_argument("--count",type=int,default=100)
A.add_argument("--jobs",type=int,default=4); A.add_argument("--seconds",type=int,default=600); A.add_argument("--fuel",action="store_true"); A.add_argument("--keep"); A.add_argument("--cases")
def call(a,D,env=None,t=30):
    try: r=subprocess.run(a,cwd=D,env={"PATH":"/usr/bin:/bin",**(env or {})},capture_output=True,timeout=t)
    except subprocess.TimeoutExpired: return "timeout",""
    return r.returncode,(r.stdout+r.stderr).decode("latin1")
def build(o,D,src,out):
    if o.target=="macos-code": return call([os.path.abspath(o.compiler),"compile",src,"--target","aarch64-macos","--output",out],D,{"KEXE_CAP_RESOURCES_35":D})
    linux=o.target!="macos"; c=os.path.abspath(o.compiler)
    a=[c,"compile",src,"--target",o.target,"--output",out,"--format","static"] if linux else [c,"compile",src,"-o",out,"--no-cache"]
    r=call(a,D,{"KEXE_CAP_RESOURCES_35":D} if linux else {"HOME":D})
    if r[0]==0: os.chmod(f"{D}/{out}",0o755)
    return r
def execute(o,D,exe,fuel=None):
    if o.target=="macos": r=call(["./"+exe],D); return r[0],(r[1].strip() if r[0]==0 else None),None,r[1]
    foreign=o.target!="x86_64-linux" and platform.machine()!="aarch64"
    if o.target=="macos-code":
        full=fuel or 1<<40
        with open(f"{D}/{exe}","rb") as f: code,entry=a64box.unpack(f.read())
        with open(f"{D}/{exe}.elf","wb") as f: f.write(a64box.elf(code,entry,full))
        os.chmod(f"{D}/{exe}.elf",0o755)
        try: r=subprocess.run((["qemu-aarch64-static"] if foreign else [])+["./"+exe+".elf"],cwd=D,capture_output=True,timeout=30)
        except subprocess.TimeoutExpired: return "timeout",None,None,""
        finally: os.unlink(f"{D}/{exe}.elf")
        if r.returncode in (-signal.SIGTRAP,-signal.SIGILL): return "stop",None,None,"stop"
        if r.returncode==99: return "no-helper",None,None,"needs a part of the macOS runtime that a64box.py does not have"
        if r.returncode or len(r.stdout)!=16: return "crash",None,None,f"ended with {r.returncode}"
        value,left=struct.unpack("<qq",r.stdout); return 0,str(value),full-left,""
    r=call((["qemu-aarch64-static"] if foreign else [])+["./"+exe],D,{"KEXE_STRUCTURED_REPORT":"1",**({"KEXE_FUEL":str(fuel)} if fuel else {})})
    m=re.search(r":status :ok :result (-?\d+)",r[1]); f=re.search(r":initial (\d+) :remaining (\d+)",r[1])
    return r[0],(m[1] if m else None),(int(f[1])-int(f[2]) if f else None),r[1]
def one(o,D,mode,seed,end):
    if time.time()>end: return "not-run",mode,seed,""
    if mode=="case": src=open(f"{o.cases}/{seed}.kotoba").read(); want=re.match(r";; expect: (\S+)",src)[1]
    else: src,want=fold.prog(seed) if mode=="fold" else gen.prog(seed,mode)
    f=f"{mode}-{seed}"; open(f"{D}/{f}.kotoba","w").write(src)
    try:
        c=build(o,D,f+".kotoba",f+".out")
        if c[0]!=0: k,d="refused",c[1][-200:]
        else:
            rc,got,used,text=execute(o,D,f+".out"); k,d="ok",""
            if rc=="no-helper" and mode=="case": k,d="not-run-here",text
            elif want=="TRAP":
                if got is not None or rc in (0,"timeout","crash","no-helper"): k,d="WRONG",f"want a trap, got {text[-120:]}"
            elif got!=want: k,d="WRONG",f"want {want}, got {got} {'' if got else text[-120:]}"
            elif o.fuel and used:
                a=execute(o,D,f+".out",used); b=execute(o,D,f+".out",used-1) if used>1 else None
                if a[1]!=want: k,d="WRONG",f"fuel {used} was used but is not enough: {a[3][-120:]}"
                elif b and (b[1] is not None or not re.search("budget/fuel|^stop$",b[3])): k,d="WRONG",f"fuel {used-1} must stop: {b[3][-120:]}"
        if k!="ok" and o.keep: os.makedirs(o.keep,exist_ok=True); open(f"{o.keep}/{f}.kotoba","w").write(src)
        return k,mode,seed,d
    finally:
        for x in (".out",".kotoba"):
            if os.path.exists(f"{D}/{f}{x}"): os.unlink(f"{D}/{f}{x}")
def main():
    o=A.parse_args(); end=time.time()+o.seconds; T=time.time(); C=collections.Counter()
    with tempfile.TemporaryDirectory(prefix="amu-diff-") as D, cf.ThreadPoolExecutor(o.jobs) as ex:
        D=os.path.realpath(D); work=[(m,s) for m in o.mode.split(",") for s in range(o.seed,o.seed+o.count)]
        cases=sorted(f[:-7] for f in os.listdir(o.cases) if f.endswith(".kotoba") and f[0]!=".") if o.cases else []
        if o.cases and not cases: sys.exit("no cases")
        work=[("case",c) for c in cases]+work
        for k,m,s,d in ex.map(lambda q:one(o,D,q[0],q[1],end),work):
            C[(m,k)]+=1
            if k!="ok" and C[(m,k)]<=10 and k!="not-run": print(k,m,s,d,flush=True)
    if cases: print("cases",len(cases),{k:n for (a,k),n in C.items() if a=="case"})
    for m in o.mode.split(","): print(m,"seeds",o.seed,"to",o.seed+o.count-1,{k:n for (a,k),n in sorted(C.items()) if a==m})
    bad=sum(n for (_,k),n in C.items() if k not in ("ok","not-run-here")); print("PASS" if not bad else "FAIL",sum(n for (_,k),n in C.items() if k=="ok"),"agreed,",bad,"did not,",round(time.time()-T),"s")
    sys.exit(1 if bad else 0)
main()
