"""faults.py TREE COMPILER [NAME..]: put one wrong change in each part of the large-map code, build that compiler, and see whether
model.py, a fixed case (fuzz/differential/cases/large-map-*), projects.py or literals.py notices it. TREE is a copy of this repository; COMPILER is an x86-64 Linux compiler built from it."""
import os,re,shutil,subprocess,sys,concurrent.futures as cf
T,C=sys.argv[1:3]; ONLY=sys.argv[3:]; N=os.environ.get('N','60'); K="seed/21-check.kotoba"; L="seed/30-lower.kotoba"
F=[("split-leaf-size",K,"g (- m l) b (+ p 1 (* l wd))","g (- 8 l) b (+ p 1 (* l wd))"),
("split-leaf-order",K,"(<= m 8)","(<= m 9)"),
("split-inner-sizes",K,"(+ (* 256 (- size z)) (* 2 (- 9 l)))","(+ (* 256 size) (* 2 (- 9 l)))"),
("split-separator",K,"nsep (vector-at q3 p2)","nsep (+ 1 (vector-at q3 p2))"),
("join-separator",K,"(+ p2 i) s)","(+ p2 i) (vector-at w (+ d 1)))"),
("join-count",K,"(- (+ a b) (bit-and a 1))","(- (+ a b) (* 2 (bit-and a 1)))"),
("join-neighbour",K,"(if (< c j) (__mt-join q2 p p2 me e s wd) (__mt-join q2 p p2 e me s wd))","(__mt-join q2 p p2 me e s wd)"),
("join-drop-child",K,"(+ p 2 l) v (+ o 4 l)","(+ p 2 l) v (+ o 2 l)"),
("delete-shrink-boundary",K,"(> n (- 33 (bit-and md 3)))","(> n (- 32 (bit-and md 3)))"),
("delete-empty-child",K,"(+ p 1 t) v (+ o 3 t)","(+ p 1 t) v (+ o 1 t)"),
("equality-size-only",K,"(= p q) (__mt-same","(= n n) (__mt-same"),
("equality-values",K,"(and (= wd 2) (not= 0 (__mt-wcmp","(and (= wd 3) (not= 0 (__mt-wcmp"),
("equality-last-item",K,"(cond (>= j k) true","(cond (>= (+ j 1) k) true"),
("order-child",K,"(if (< x (vector-at v (+ o (* 2 i))))","(if (<= x (vector-at v (+ o (* 2 i))))"),
("order-slot",K,"(if (< k x) (recur (+ i 1) (+ p w))","(if (<= k x) (recur (+ i 1) (+ p w))"),
("order-strings",K,"(< (__mt-cmp x (vector-at v (+ o (* 2 c))) md) 0)","(<= (__mt-cmp x (vector-at v (+ o (* 2 c))) md) 0)"),
("old-version-overwritten",K,"(vector-assoc! (vector-assoc! q 0 n) 1 r)]","(vector-assoc! (vector-assoc! q 0 n) 1 r) z (vector-assoc! m 0 n)]"),
("tree-from-small",K,"(- (quot (* c (+ i 1)) l) at)","(- (quot (* c (+ i 1)) (+ l 1)) at)"),
("rank",K,"(if (< i z) (+ (* c 4294967296) i)","(if (<= i z) (+ (* c 4294967296) i)"),
("list-values",K,"(+ o mode (* i wd))","(+ o 1 (* i wd))"),
("path-reference",K,"(< w 65536)) (+ h w) w)","(< w 65536)) w w)"),
("lower-scan-value",L,"(lw-emit OP-CONST (inc t) 65535) (lw-emit OP-BIN BOP-AND t) (lw-emit OP-LSET i t)","(lw-emit OP-CONST (inc t) 32767) (lw-emit OP-BIN BOP-AND t) (lw-emit OP-LSET x t)"),
("lower-count",L,"(lw-emit OP-LABEL l) (lw-emit OP-LGET t (inc cs)) (cond-> (= w 2) (lw-halve t))","(lw-emit OP-LABEL l) (lw-emit OP-LGET t (inc cs))"),
("lower-map-item-flat",L,"(+ (if (lw-open? M) 576 64)","(+ (if (lw-open? M) 64 64)"),
("order-map-keys",K,"(if (= p q) 0 (__mt-words","(if (= p q) 1 (__mt-words"),
("order-map-keys-count",K,"(cond (< i j) -1 (> i j) 1 (= a0 b0) 0","(cond (= a0 b0) 0"),
("project-closed-module",K,"(ck-r6b-lib-n S T (bit-or ck-mt-open-g","(ck-r6b-lib-n S T (bit-or 0"),
("lower-flags-lost",L,"FN2-FLAGS) 1024)) M1 (lw-fn M1 f)","FN2-FLAGS) 1024)) (lw-set-ff M1 f FF-KIND FK-DEF) (lw-fn M1 f)"),
("lower-merge-with",L,"(lw-emit OP-LGET (inc t) (+ s 6)) (lw-emit OP-LSET s (inc t))","(lw-emit OP-LGET (inc t) (+ s 6))"),
("small-insert-shift",L,"(lw-blit s j n nv w t)","(lw-blit s j n nv 0 t)"),
("small-delete-shift",L,"(lw-blit c i n nv (- 0 w) t)","(lw-blit c i n nv 0 t)"),
("small-values",L,"(lw-emit OP-CONST (+ t 4) off)","(lw-emit OP-CONST (+ t 4) 0)"),
("literal-order",L,"(lw-item s e (inc t)) (lw-ltm md t) (lw-emit OP-BRZ t (+ l 2))","(lw-item s e (inc t)) (lw-ltm md t) (lw-emit OP-BRNZ t (+ l 2))"),
("literal-same-item",L,"(= w 1) (lw-emit OP-BR (+ l 4))","(= w 3) (lw-emit OP-BR (+ l 4))"),
("literal-same-key",L,"(cond-> (= w 2) (lw-emit OP-TRAP 18)","(cond-> (= w 3) (lw-emit OP-TRAP 18)"),
("literal-length",L,"(cond-> (= w 1) (lw-trim","(cond-> (= w 3) (lw-trim")]
H=os.path.dirname(os.path.abspath(__file__))
def build(d):
    os.makedirs(d+"/new"); names=[l for l in open(d+"/tree/seed/FULL-MANIFEST").read().split("\n") if l and l[0]!="#"]
    open(d+"/new/full.kotoba","w").write("".join(open(d+"/tree/"+n).read()+"\n" for n in names)); a=os.path.realpath(d+"/new")
    r=subprocess.run([os.path.abspath(C),"compile","full.kotoba","--target","x86_64-linux","--output","F1.elf","--format","static"],cwd=a,env={"PATH":"/usr/bin:/bin","KEXE_CAP_RESOURCES_35":a},capture_output=True,text=True)
    if r.returncode==0: os.chmod(a+"/F1.elf",0o755)
    return r
def cases(c,d):
    """names of the fixed cases that fuzz/differential/run.py reports with compiler c"""
    X=H+"/../differential"; shutil.rmtree(d+"/cases",ignore_errors=True); os.makedirs(d+"/cases")
    for n in os.listdir(X+"/cases"):
        if n.startswith("large-map"): shutil.copy(X+"/cases/"+n,d+"/cases")
    r=subprocess.run(["python3",X+"/run.py","--compiler",c,"--target","x86_64-linux","--mode","general","--count","0","--jobs","1","--cases",d+"/cases"],capture_output=True,text=True)
    q=subprocess.run(["python3",H+"/projects.py",c,H+"/../../seed/x86_64-kx64-runner.kotoba"],capture_output=True,text=True)
    w=subprocess.run(["python3",H+"/literals.py",c,"linux","-","40"],cwd=d,capture_output=True,text=True)
    return re.findall(r"case (large-map[a-z-]*)",r.stdout)+(["projects"] if q.returncode else [])+(["literals"] if w.returncode else []),r.returncode or q.returncode or w.returncode
def one(f):
    name,p,a,b=f; d=f"faults/{name}"; shutil.rmtree(d,ignore_errors=True); shutil.copytree(T+"/seed",d+"/tree/seed",ignore=shutil.ignore_patterns("bootstrap","tests","bench")); q=f"{d}/tree/{p}"; s=open(q).read()
    if s.count(a)<1: return name,"NO SUCH TEXT"
    open(q,"w").write(s.replace(a,b,1)); r=build(d)
    if not os.path.exists(d+"/new/F1.elf"): return name,"no compiler: "+(r.stdout+r.stderr)[-200:]
    r=subprocess.run(["python3",H+"/model.py","--compiler",d+"/new/F1.elf","--count",N,"--jobs","1","--keep",d+"/failed"],capture_output=True,text=True)
    out=r.stdout.strip().splitlines()[-1]; shutil.rmtree(d+"/tree"); b,c=cases(d+"/new/F1.elf",d+"/new")
    return name,("noticed " if r.returncode or c else "MISSED ")+out+(" cases: "+" ".join(b) if c else "")
shutil.rmtree("faults/none",ignore_errors=True); os.makedirs("faults/none"); g=cases(C,"faults/none")
if g[1]: sys.exit("the unchanged compiler already fails: %s"%(g,))
with cf.ThreadPoolExecutor(2) as e:
    for r in cf.as_completed([e.submit(one,f) for f in F if not ONLY or f[0] in ONLY]): print("%-26s %s"%r.result(),flush=True)
