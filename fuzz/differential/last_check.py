"""The last check of a build (KOTOBA-1078): no program is built whose code asks for more than its capability list says.

  last_check.py COMPILER      COMPILER builds this source; on Linux x86-64: bin/amu-linux-x86_64, or what build.py made

The check may never fire in a sound compiler, so it is tested with compilers that are broken on purpose, one for each way in
which a call can be missing from the list. Every one of them must refuse the program with E2189 and leave no output behind,
and the compiler as it is must build the same programs.
"""
import concurrent.futures as cf,hashlib,os,re,subprocess,sys,tempfile
T=os.path.abspath(__file__+"/../../..")
DIAL='(string-length (typed-cap-call :net/dial :string :string "127.0.0.1:9"))'
ONE={"dial":f"(ns a (:export [main]))\n(defn main [] :i64 {DIAL})\n","clock":"(ns a (:export [main]))\n(defn main [] :i64 (perform :clock/now 0))\n"}
LIB,PRINT=(f"(ns h (:export [g]))\n(defn g [] :i64 {x})\n" for x in (DIAL,'(do (println "x") 1)'))
def entry(n): return f"(ns a (:require [h :as h]) (:export [main]))\n(defn main [] :i64 (+ (h/g) {n}))\n"
SINGLE=[(t,p) for p in ONE for t in ("x86_64-linux","aarch64-linux","aarch64-macos","wasm32-browser","js-browser")]
PROJECT=[("aarch64-macos","project"),("aarch64-macos","objects"),("x86_64-linux","project")]
WASI=[("wasm32-wasi","project")]   # its library prints: Wasm has no :net/dial
dial=[r for r in SINGLE if r[1]=="dial"]; clock=[r for r in SINGLE if r[1]=="clock"]
# name: file, text, its replacement, how often the text is there, the routes that must refuse
BROKEN={
 "a wrong number in a typed call":("30-lower","    KW-NET-DIAL WIRE-NET-DIAL\n","    KW-NET-DIAL WIRE-NET-LISTEN\n",1,dial+PROJECT),
 "a wrong number in perform":("30-lower","    KW-CLOCK-NOW 7\n","    KW-CLOCK-NOW 20\n",1,clock),
 "a number that is no capability":("30-lower","    KW-NET-DIAL WIRE-NET-DIAL\n","    KW-NET-DIAL 0\n",1,dial+PROJECT),
 "perform without its number":("30-lower","(lw-emit OP-CAP (lw-wire code) CK-I64 t)","(lw-emit OP-RT RT-CAP-CALL 1 t)",1,clock),
 "the bit is not noted by the type checker":("21-check","(reset! m (nm-put @m MM-CAPS (bit-or (vector-at @m MM-CAPS) (ck-wire-bit w))))","(reset! m (nm-put @m MM-CAPS (vector-at @m MM-CAPS)))",1,SINGLE+PROJECT+WASI),
 "a capability without a bit":("21-check","(and (>= w 0) (< w 47))","(and (>= w 0) (< w 45))",1,dial+PROJECT),
 "a library is left out of the printed list":("60-proj","(let [v (vector-at V w)\n","(let [v (if (> m 0) 0 (vector-at V w))\n",1,[PROJECT[0],PROJECT[2],*WASI]),
 "a library is left out of the limits":("60-proj","(bit-or (pj-l L pj-k-caps) (pj-caps-sites-mask V))","(if (> m 0) (pj-l L pj-k-caps) (bit-or (pj-l L pj-k-caps) (pj-caps-sites-mask V)))",1,[PROJECT[0],PROJECT[2],*WASI]),
 "an object does not say what it asks for":("60-proj","                          ucaps (pj-l LW0 pj-k-caps)\n","                          ucaps 0\n",1,[PROJECT[1]]),
 "a module from the cache is left out of the list":("60-proj","                      ucaps (pj-incr-parse-u64 (pj-incr-field ml 5))\n","                      ucaps 0\n",1,[("aarch64-macos","objects again")]),
}
def build(compiler,D,k,name):
    d=f"{D}/{k}"; os.mkdir(d); text=""
    with open(T+"/seed/FULL-MANIFEST") as m: names=[l.strip() for l in m if l.strip() and l[0]!="#"]
    for n in names:
        with open(f"{T}/{n}") as g: s=g.read()
        if name and n.endswith("/"+BROKEN[name][0]+".kotoba"):
            _,old,new,count,_=BROKEN[name]; assert s.count(old)==count,f"{name}: the text to break is there {s.count(old)} times, not {count}"; s=s.replace(old,new)
        text+=s+"\n"
    with open(d+"/full.kotoba","w") as f: f.write(text)
    r=run(compiler,d,"compile","full.kotoba","--target","x86_64-linux","--output","amu","--format","static"); assert r[0]==0,(name,r)
    os.chmod(d+"/amu",0o755); return d
def run(c,d,*a):
    r=subprocess.run([c,*a],cwd=d,env={"PATH":"/usr/bin:/bin","KEXE_CAP_RESOURCES_35":d},capture_output=True,text=True,errors="replace",timeout=300); return r.returncode,r.stdout+r.stderr
def lock(d,n,lib):
    h=lambda s:hashlib.sha256(s.encode()).hexdigest(); a,b=d+"/a.kotoba",d+"/h.kotoba"
    for f,s in ((a,entry(n)),(b,lib)):
        with open(f,"w") as g: g.write(s)
    text=f"KSL2\nentry {a}\nmodule a {a}\nmodule h {b}\nfile {h(entry(n))} {a}\nfile {h(lib)} {b}\n"
    with open(d+"/l.ksl","w") as g: g.write(text)
    return a,["--source-lock",d+"/l.ksl","--source-lock-sha256",h(text)]
def route(d,t,p):
    """(exit code, text, is there an output) of one build"""
    lib=PRINT if t=="wasm32-wasi" else LIB; c=d+"/amu"; w=tempfile.mkdtemp(dir=d); out=w+"/out"; fmt={"x86_64-linux":["--format","static"],"aarch64-linux":["--format","static"]}.get(t,[])
    if p in ONE:
        with open(w+"/p.kotoba","w") as f: f.write(ONE[p])
        r=run(c,w,"compile",w+"/p.kotoba","--target",t,"--output",out,*fmt)
    else:
        if t in ("x86_64-linux","wasm32-wasi"): fmt=["--format","public"]
        if p.startswith("objects"): os.mkdir(w+"/obj"); fmt=["--object-dir",w+"/obj"]
        a,l=lock(w,1,lib); r=run(c,w,"compile",a,"--target",t,"--output",out,*fmt,*l)
        if p=="objects again":   # only the program changes: the library comes from the cache
            if r[0]: return r[0],"the first build: "+r[1],False
            os.unlink(out); a,l=lock(w,2,lib); r=run(c,w,"compile",a,"--target",t,"--output",out,*fmt,*l)
            if r[0]==0 and ":reused 1" not in r[1]: return 1,"nothing was reused: "+r[1],False
    return r[0],r[1],os.path.exists(out)
def main():
    compiler=os.path.abspath(sys.argv[1]); bad=n=0
    with tempfile.TemporaryDirectory(prefix="amu-last-") as D, cf.ThreadPoolExecutor(4) as ex:
        D=os.path.realpath(D); names=[None,*BROKEN]; made=[ex.submit(build,compiler,D,k,x) for k,x in enumerate(names)]
        jobs=[(x,r,ex.submit(route,m.result(),*r)) for x,m in zip(names,made) for r in (SINGLE+PROJECT+WASI+[("aarch64-macos","objects again")] if x is None else BROKEN[x][4])]
        for x,(t,p),j in jobs:
            rc,text,there=j.result(); n+=1
            good=(rc==0 and there) if x is None else (rc!=0 and not there and "E2189" in text and "This is a fault in amu, not in your program" in text)
            if not good: bad+=1; print("WRONG",x or "the compiler as it is","|",t,p,"| exit",rc,"| output" if there else "|",repr(text[-300:]))
    print("FAIL" if bad else "PASS",f"{n-bad} of {n}, {len(BROKEN)} compilers broken on purpose"); sys.exit(1 if bad else 0)
main()
