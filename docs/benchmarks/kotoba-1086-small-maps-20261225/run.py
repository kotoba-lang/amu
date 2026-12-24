"""run.py BEFORE AFTER linux|macos|wasm PACKAGER|NODE|- [RUNS]: many small maps and sets, both compilers in turn.
Median user+system time in ms, peak memory in MB, and how many maps one run can make before "out of memory"."""
import atexit,os,shutil,statistics,subprocess,sys,tempfile
H=os.path.dirname(os.path.abspath(__file__)); M=os.path.join(H,"../../../fuzz/maps"); sys.path.insert(0,M)
C=[os.path.abspath(x) for x in sys.argv[1:3]]; S=sys.argv[3]; P=sys.argv[4]; R=int(sys.argv[5]) if len(sys.argv)>5 else 9; D=os.path.realpath(tempfile.mkdtemp()); atexit.register(shutil.rmtree,D,True)
if S=="macos":
    import macbuild; macbuild.fd3(D)
L5='{"id" i "price" (* 3 i) "count" (rem i 100) "shop" (rem i 7) "day" (rem i 365)}'
A5='(assoc (typed-map-new [:map :string :i64]) "id" i "price" (* 3 i) "count" (rem i 100) "shop" (rem i 7) "day" (rem i 365))'
GROW='(defn- grow [n :i64] [:map :i64 :i64] (loop [i 0 m (typed-map-new [:map :i64 :i64])] (if (= i n) m (recur (+ i 1) (assoc m (rem (* 7 i) 31) i)))))\n'
SET='(defn- grow [n :i64] [:set :i64] (loop [i 0 m (typed-set-new [:set :i64])] (if (= i n) m (recur (+ i 1) (conj m (rem (* 7 i) 31))))))\n'
many=lambda g:lambda n:f'(ns p (:export [main]))\n{g}(defn main [] :i64 (loop [i 0 s 0] (if (= i {n}) (if (= s {30*n}) 0 1) (recur (+ i 1) (+ s (count (grow 30)))))))\n'
def table(row):   # the rows stand in blocks of 250: conj on a long list copies it on macOS (amu#2010), which is not measured here
    T="[:map :string :i64]"
    return lambda n:(f'(ns p (:export [main]))\n(defn- block [a :i64 n :i64] [:list {T}] (loop [i a t (typed-list-new [:list {T}])] (if (= i n) t (recur (+ i 1) (conj t {row})))))\n'
      f'(defn- table [n :i64] [:list [:list {T}]] (loop [i 0 t (typed-list-new [:list [:list {T}]])] (if (>= i n) t (recur (+ i 250) (conj t (block i (if (< (+ i 250) n) (+ i 250) n)))))))\n'
      f'(defn- total [t [:list [:list {T}]]] :i64 (loop [b 0 i 0 s 0] (if (= b (count t)) s (if (= i (count (nth t b))) (recur (+ b 1) 0 s) (recur b (+ i 1) (+ s (* (get (nth (nth t b) i) "price" 0) (get (nth (nth t b) i) "count" 0))))))))\n'
      f'(defn main [] :i64 (if (= (total (table {n})) {sum(3*i*(i%100) for i in range(n))}) 0 1))\n')
words=lambda n:open(H+"/../kotoba-1086-large-maps-20261225/words.kotoba").read()
# name: (program, size for the time, largest size for the limit)
T={"maps of 30 entries":(many(GROW),500 if S=="wasm" else 4000,2**20),"sets of 30 items":(many(SET),500 if S=="wasm" else 4000,2**20),"table, rows written out":(table(L5),12000 if S=="wasm" else 100000,2**23),
   "table, rows by assoc":(table(A5),12000 if S=="wasm" else 100000,2**23),"word count":(words,0,0)}
def build(c,s,x):
    open(f"{D}/p.kotoba","w").write(s); o=f"{D}/{x}"
    if S=="macos":
        e=macbuild.build(c,os.path.abspath(P),D,"p"); assert not e,e; os.rename(f"{D}/p.macho",o); return [o]
    t,f=("x86_64-linux",["--format","static"]) if S=="linux" else ("wasm32-wasi",[])
    if os.path.exists(o): os.unlink(o)
    q=subprocess.run([c,"compile","p.kotoba","--target",t,"--output",x,*f],cwd=D,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True); assert q.returncode==0,(q.stdout+q.stderr)[:400]; os.chmod(o,0o755)
    return [o] if S=="linux" else [P,"--no-warnings",M+"/wasi.mts",o]
def run(a):
    p=subprocess.Popen(a,cwd=D,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,env={"PATH":"/bin"}); e=p.stderr.read(); _,st,u=os.wait4(p.pid,0)
    return st,(u.ru_utime+u.ru_stime)*1e3,u.ru_maxrss/(1048576 if S=="macos" else 1024),e
def limit(c,g,hi):
    lo=0; hi0=hi; n=256
    while n<=hi0:
        if run(build(c,g(n),"l"))[0]: hi=n; break
        lo=n; n*=2
    while hi-lo>max(1,lo//50):
        m=(lo+hi)//2; lo,hi=(lo,m) if run(build(c,g(m),"l"))[0] else (m,hi)
    return lo
print("load",os.getloadavg())
for k,(g,n,hi) in T.items():
    b=[build(c,g(n),x) for c,x in zip(C,"ba")]; r=[[],[]]
    for i in range(R):
        for j in ((0,1) if i%2 else (1,0)):
            z=run(b[j]); r[j].append(z) if z[0]==0 else r[j].append((z[0],float("nan"),float("nan")))
    m=[[statistics.median(z[q] for z in x) for q in (1,2)] for x in r]; q=[limit(c,g,hi) if hi else "-" for c in C]
    print(f"{k:26s} n={n:<7} ms {m[0][0]:8.1f} -> {m[1][0]:8.1f}   MB {m[0][1]:7.0f} -> {m[1][1]:7.0f}   most in one run {q[0]} -> {q[1]}",flush=True)
print("load",os.getloadavg())
