"""small.py BASE NEW PACKAGER|- [RUNS]: small maps and sets, both compilers, runs alternated; median user time in ms"""
import os,resource,statistics,subprocess,sys,tempfile
B,N,P=[os.path.abspath(x) if x!="-" else None for x in sys.argv[1:4]]; R=int(sys.argv[4]) if len(sys.argv)>4 else 24; H=os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0,H+"/../../../fuzz/maps"); D=os.path.realpath(tempfile.mkdtemp())
MK="(defn- mk [n :i64] [:map :i64 :i64] (loop [i 0 m (typed-map-new [:map :i64 :i64])] (if (= i n) m (recur (+ i 1) (assoc m i (* 3 i))))))\n(defn- sk [n :i64] [:set :i64] (loop [i 0 m (typed-set-new [:set :i64])] (if (= i n) m (recur (+ i 1) (conj m (* 3 i))))))\n(defn- mt [n :i64] [:map :string :i64] (loop [i 0 m (typed-map-new [:map :string :i64])] (if (= i n) m (recur (+ i 1) (assoc m (string-from-i64 (+ 100 i)) (* 3 i))))))\n"
L=lambda pre,ex,n:MK+f"(defn- run [n :i64] :i64 (let [{pre}] (loop [i 0 s 0] (if (= i n) s (recur (+ i 1) (+ s {ex}))))))\n(defn main [] :i64 (if (= (run {n}) -1) 1 0))"
T={"get, 1 entry":L("m (mk 1)","(get m (bit-and i 1) 0)",20000000),"get, 8 entries":L("m (mk 8)","(get m (bit-and i 7) 0)",10000000),"get, 31 entries":L("m (mk 31)","(get m (bit-and i 31) 0)",4000000),"contains?, 16 entries":L("m (mk 16)","(if (contains? m (bit-and i 31)) 1 0)",6000000),
"get, 16 string keys":L("m (mt 16) k (string-concat \"10\" \"7\")","(get m k 0)",3000000),"count of a map":L("m (mk 8)","(count m)",60000000),"nth of a set":L("m (sk 8)","(nth m (bit-and i 7))",40000000),"assoc, 8 entries":L("m (mk 8)","(count (assoc m (bit-and i 7) i))",1000000),"assoc, 30 entries":L("m (mk 30)","(count (assoc m (rem i 30) i))",400000),"dissoc, 16 entries":L("m (mk 16)","(count (dissoc m (bit-and i 15)))",100000),"typed-map-equal, 16":L("m (mk 16) o (mk 16)","(if (typed-map-equal [:map :i64 :i64] m o) 1 0)",300000),"reduce over a set, 16":L("m (sk 16)","(reduce + i m)",2000000),"nth of (keys m), 16":L("m (keys (mk 16))","(nth m (bit-and i 15))",40000000),"assoc, 16 string keys":L("m (mt 16) k (string-concat \"10\" \"7\")","(count (assoc m k i))",300000),"count keys, 16":L("m (mk 16)","(count (keys m))",600000)}
if P: import macbuild; macbuild.fd3(D)
print("load",os.getloadavg())
for i,(n,s) in enumerate(T.items()):
    X=[]
    for j,c in enumerate((B,N)):
        f=f"{'bn'[j]}{i}"; open(f"{D}/{f}.kotoba","w").write(f"(ns {f} (:export [main]))\n"+s)
        if P: e=macbuild.build(c,P,D,f); x=f"{D}/{f}.macho"
        else: q=subprocess.run([c,"compile",f+".kotoba","--target","x86_64-linux","--output",f+".elf","--format","static"],cwd=D,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True); e=(q.stdout+q.stderr) if q.returncode else None; x=f"{D}/{f}.elf"; e or os.chmod(x,0o755)
        if e: sys.exit(n+" "+e)
        X.append(x)
    t=[[],[]]
    for k in range(R):
        for j in ((0,1) if k%2 else (1,0)):
            a=resource.getrusage(resource.RUSAGE_CHILDREN).ru_utime; q=subprocess.run([X[j]],capture_output=True); t[j].append((resource.getrusage(resource.RUSAGE_CHILDREN).ru_utime-a)*1000); assert q.returncode==0,(n,q)
    a,b=[statistics.median(x) for x in t]; print(f"{n:24}{a:8.1f}{b:8.1f} {100*(b/a-1):+6.1f} %   min {min(t[0]):.1f} {min(t[1]):.1f}",flush=True)
print("load",os.getloadavg())
