"""Maps and sets that cross module borders (KOTOBA-1086): the result of each project against the expected one.
projects.py COMPILER RUNNER: x86-64 Linux; RUNNER is seed/x86_64-kx64-runner.kotoba
projects.py bin/amu - macos: the public command line on macOS"""
import atexit,hashlib,os,re,shutil,subprocess,sys,tempfile
C=os.path.abspath(sys.argv[1]); D=os.path.realpath(tempfile.mkdtemp()); atexit.register(shutil.rmtree,D,True); 
F0={"a":"""(ns a (:export [mk look mks]))
(defn mk [n :i64] [:map :i64 :i64] (loop [i 0 m (typed-map-new [:map :i64 :i64])] (if (= i n) m (recur (+ i 1) (assoc m i (* 2 i))))))
(defn mks [n :i64] [:set :string] (loop [i 0 m (typed-set-new [:set :string])] (if (= i n) m (recur (+ i 1) (conj m (string-from-i64 i))))))
(defn look [m [:map :i64 :i64] k :i64] :i64 (get m k -1))
""","b":"""(ns b (:require [a :as a]) (:export [sum]))
(defn sum [n :i64] :i64 (+ (get (a/mk n) (- n 1) -7) (count (a/mk n)) (if (contains? (a/mks n) "7") 1 0) (count (a/mks n))))
""","main":"""(ns main (:require [a :as a] [b :as b]) (:export [main]))
(defn main [] :i64 (let [r (+ (b/sum 1000) (b/sum 20) (count (keys (a/mk 100))) (a/look (a/mk 50) 49) (nth (vals (a/mk 40)) 39))] r))
"""}
MK="(defn- mk [n :i64] [:set :i64] (loop [i 0 s (typed-set-new [:set :i64])] (if (= i n) s (recur (+ i 1) (conj s i)))))\n(defn- mm [n :i64] [:map :i64 :i64] (loop [i 0 s (typed-map-new [:map :i64 :i64])] (if (= i n) s (recur (+ i 1) (assoc s i (* 7 i))))))\n(defn- mt [n :i64] [:map :string :i64] (loop [i 0 s (typed-map-new [:map :string :i64])] (if (= i n) s (recur (+ i 1) (assoc s (string-from-i64 (+ 100 i)) i)))))\n"
def two(sig,body,call,want): return ({"a":f"(ns a (:export [f]))\n(defn f [{sig}] :i64 {body})\n","main":"(ns main (:require [a :as a]) (:export [main]))\n"+MK+f"(defn main [] :i64 (a/f {call}))\n"},want)
S="s [:set :i64]"; M="m [:map :i64 :i64]"; X="m [:map :string :i64]"; T=[(F0,4354)]
for n in (5,32,33,40,200):
    T+=[two(S,"(count s)",f"(mk {n})",n),two(S,"(if (contains? s 3) 1 0)",f"(mk {n})",1),two(S,"(nth s 3)",f"(mk {n})",3),two(S,"(reduce + 0 s)",f"(mk {n})",n*(n-1)//2),
    two(M,"(count m)",f"(mm {n})",n),two(M,"(get m 1 0)",f"(mm {n})",7),two(M,"(count (keys m))",f"(mm {n})",n),two(M,"(nth (vals m) 4)",f"(mm {n})",28),two(X,"(get m \"104\" -1)",f"(mt {n})",4),
    two(S,"(count (disj s 0))",f"(mk {n})",n-1),two(M,"(count (dissoc m 0))",f"(mm {n})",n-1),two(M+" k "+M[2:],"(if (typed-map-equal [:map :i64 :i64] m k) 1 0)",f"(mm {n}) (mm {n})",1),
    two("o [:option [:set :i64]]","(count (option-value-of [:option [:set :i64]] o (typed-set-new [:set :i64])))",f"(option-some-of [:option [:set :i64]] (mk {n}))",n),
    two("l [:list [:map :i64 :i64]]","(count (nth l 0))",f"(typed-list-new [:list [:map :i64 :i64]] (mm {n}))",n)]
    # items and keys that are collections, with one that is absent
    for ty,one in ((":vector-i64","[%s 5]"),("[:list :string]",'(typed-list-new [:list :string] "x" (string-from-i64 %s))'),("[:map :i64 :i64]","(typed-map-new [:map :i64 :i64] 5 %s)")):
        Q=f"[:set {ty}]"; W=f"[:map {ty} :i64]"; more=f"(defn- qs [n :i64 b :i64] {Q} (loop [i 0 s (typed-set-new {Q})] (if (= i n) s (recur (+ i 1) (conj s {one%'(+ i b)'})))))\n(defn- qm [n :i64] {W} (loop [i 0 s (typed-map-new {W})] (if (= i n) s (recur (+ i 1) (assoc s {one%'i'} i)))))\n"
        for sig,body,call,want in ((f"s {Q} k :i64",f"(if (contains? s {one%'k'}) 1 0)",f"(qs {n} 0) {n+7}",0),(f"s {Q} k :i64",f"(if (contains? s {one%'k'}) 1 0)",f"(qs {n} 0) 3",1),(f"s {Q} k :i64",f"(count (disj s {one%'k'}))",f"(qs {n} 0) {n+7}",n),
          (f"m {W} k :i64",f"(get m {one%'k'} -1)",f"(qm {n}) {n+7}",-1),(f"m {W} k :i64",f"(get m {one%'k'} -1)",f"(qm {n}) 4",4),(f"m {W} k :i64",f"(count (dissoc m {one%'k'}))",f"(qm {n}) {n+7}",n),(f"a {Q} b {Q}",f"(if (typed-set-equal {Q} a b) 1 0)",f"(qs {n} 0) (qs {n} 1)",0),(f"a {Q} b {Q}",f"(if (typed-set-equal {Q} a b) 1 0)",f"(qs {n} 2) (qs {n} 2)",1)):
            p=two(sig,body,call,want); p[0]["main"]=p[0]["main"].replace("(defn main",more+"(defn main"); T.append(p)
    p=two(S,"(g s)",f"(mk {n})",n); p[0]["a"]=p[0]["a"]+"(defn- g [s [:set :i64]] :i64 (count s))\n"; T.append(p)
sha=lambda p:hashlib.sha256(open(p,"rb").read()).hexdigest(); E={"KEXE_STACK_BYTES":"8388608","KEXE_CAP_RESOURCES_35":D}
def run(a,env):   # a program that does not end within 20 seconds is a wrong one
    try: return subprocess.run(a,cwd=D,env=env,capture_output=True,text=True,errors="replace",timeout=20)
    except subprocess.TimeoutExpired: return subprocess.CompletedProcess(a,124,"","timeout")
go=lambda a,**k:run(a,{**E,**k})
mac=len(sys.argv)>3
if not mac:
    open(D+"/runner.kotoba","w").write(open(sys.argv[2]).read()); r=go([C,"compile","runner.kotoba","--target","x86_64-linux","--output","runner.elf","--format","kx64-runner"]); assert r.returncode==0,r; os.chmod(D+"/runner.elf",0o755)
bad=0
for i,(F,want) in enumerate(T):
    d=f"{D}/p{i}"; os.makedirs(d); P=[]
    for n in sorted(F): open(f"{d}/{n}.kotoba","w").write(F[n]); P.append(f"{d}/{n}.kotoba")
    if mac:   # the public command line; the number is read back as text
        s=open(d+"/main.kotoba").read().replace("(defn main [] :i64","(defn- go [] :i64")+"(defn main [] :i64 (let [w (typed-cap-call :io/write :string :string (string-concat (string-from-i64 (go)) \"\\n\"))] 0))\n"; open(d+"/main.kotoba","w").write(s)
        r=run([C,"run",d+"/main.kotoba","--source-path",d],{"PATH":"/usr/bin:/bin","HOME":D}); got=(r.stdout.split() or [None])[0]
    else:
        open(d+".ksl","w").write(f"KSL1\nentry {d}/main.kotoba\nroot {d}\n"+"".join(f"file {sha(p)} {p}\n" for p in P))
        r=go([C,"compile",d+"/main.kotoba","--target","x86_64-linux","--output",d+".kx64","--format","kx64-v1","--source-path",d,"--source-lock",d+".ksl","--source-lock-sha256",sha(d+".ksl")])
        if r.returncode==0: open(d+".bin","wb").write(open(d+".kx64","rb").read().split(b"\n\n",1)[1]); r=go([D+"/runner.elf",d+".bin","0","0","x86_64","-"],KEXE_STRUCTURED_REPORT="1",KEXE_ALLOW="-")
        m=re.search(r":result (-?\d+)",r.stdout); got=m[1] if m else None
    if got!=str(want): bad+=1; print("BAD",F["a"][22:].strip()[:150],"want",want,"got",got,(r.stdout+r.stderr)[:160] if bad<4 else "")
    if bad==10: print("10 wrong results, the rest is left out"); sys.exit(1)
print(len(T)-bad,"ok",bad,"bad"); sys.exit(1 if bad else 0)
