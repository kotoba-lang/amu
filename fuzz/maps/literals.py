"""literals.py COMPILER [linux|wasm|macos] [NODE|PACKAGER] [COUNT] [SEED]: maps and sets written out in the source, of 0 to 31
entries and 0 to 32 items, with computed keys in any order. Checks order, values, count, lookup, dissoc/disj, keys/vals and
equality of the same content written in another order; items of a set may be the same, the same key twice stops a map."""
import atexit,os,random,re,shutil,subprocess,sys,tempfile
C=os.path.abspath(sys.argv[1]); T=sys.argv[2] if len(sys.argv)>2 else "linux"; X=sys.argv[3] if len(sys.argv)>3 else "-"; N=int(sys.argv[4]) if len(sys.argv)>4 else 40; S=int(sys.argv[5]) if len(sys.argv)>5 else 1
H=os.path.dirname(os.path.abspath(__file__)); D=os.path.realpath(tempfile.mkdtemp()); atexit.register(shutil.rmtree,D,True)
if T=="macos": sys.path.insert(0,H); import macbuild; macbuild.fd3(D)
s64=lambda x:(x+2**63)%2**64-2**63
# a is 3 when the program runs
def ck(n): return f"(+ a {n-3})" if n%3 else str(n)
# kind: (type, source of a key, its place in the order, its number in the check)
K={"i64":(":i64",ck,lambda n:n,"{}",lambda n:n),
   "string":(":string",lambda n:f'(string-concat "k" (string-from-i64 {ck(n)}))' if n%2 else f'"k{n}"',lambda n:f"k{n}".encode(),"(string-length {})",lambda n:len(f"k{n}")),
   "list":("[:list :i64]",lambda n:f"(typed-list-new [:list :i64] {ck(n%7) if n%4 else ''} {ck(n)})",lambda n:(2,n%7,n) if n%4 else (1,n),"(+ (count {0}) (* 5 (nth {0} 0)))",lambda n:2+5*(n%7) if n%4 else 1+5*n)}
def prog(r):
    fs=[];want=0;calls=[]
    for f in range(6):
        isset=r.random()<.45; k=r.choice(["i64","i64","string","list" if isset else "string"]); ty,src,order,num_,val=K[k]; top=32 if isset else 31; n=r.choice([0,1,2,3,4,5,5,8,r.randint(0,top),top])
        ks=r.sample(range(-60,60),n)
        if r.random()<.2: ks.sort(key=order,reverse=r.random()<.5)
        w=ks+([r.choice(ks) for _ in range(r.randint(0,top-n))] if isset and ks and r.random()<.5 else [])
        if len(w)>n: r.shuffle(w)
        so=sorted(ks,key=order); v=lambda x:x*x+f; p=ks[:]; r.shuffle(p); gone=r.choice(ks) if ks else 99; left=[x for x in so if x!=gone]; h=0
        kv=lambda l:" ".join(src(x)+" "+str(v(x)) for x in l); it=lambda l:" ".join(map(src,l))
        CT=f"[:set {ty}]" if isset else f"[:map {ty} :i64]"; mk=(lambda l:f"(typed-set-new {CT} {it(l)})") if isset else (lambda l:f"(typed-map-new {CT} {kv(l)})")
        eq="typed-set-equal" if isset else "typed-map-equal"
        if isset: walk=f"(defn- w{f} [m {CT}] :i64 (loop [i 0 h (count m)] (if (= i (count m)) h (let [x (nth m i)] (recur (+ i 1) (+ (* h 31) {num_.format('x')}))))))"
        else: walk=f"(defn- w{f} [m {CT}] :i64 (let [ks (keys m) vs (vals m)] (loop [i 0 h (count m)] (if (= i (count m)) h (let [x (nth ks i)] (recur (+ i 1) (+ (* h 31) {num_.format('x')} (* 7 (nth vs i)) (get m x -1))))))))"
        def W(l):
            h=len(l)
            for x in l: h=s64(h*31+val(x)+(0 if isset else 8*v(x)))
            return h
        fs.append(walk+f"\n(defn- f{f} [a :i64] :i64 (let [m {mk(w)} q {mk(p)} d ({'disj' if isset else 'dissoc'} m {src(gone)}) e {mk(p)}] (+ (w{f} m) (* 3 (w{f} d)) (* 5 (w{f} q)) (if ({eq} {CT} m e) 1 0) (if ({eq} {CT} m d) 10 0) (if (contains? m {src(gone)}) 100 0))))")
        want=s64(want*7+W(so)+3*W(left)+5*W(so)+1+(0 if ks else 10)+(100 if ks else 0)); calls.append(f)
    dup=r.random()<.15; body="0"
    for f in calls: body=f"(+ (* 7 {body}) (f{f} a))"
    if dup:
        k=r.randint(2,31); l=r.sample(range(100),k-1); l.insert(r.randint(0,k-1),r.choice(l)); fs.append("(defn- g [a :i64] :i64 (count (typed-map-new [:map :i64 :i64] "+" ".join(f"(+ a {x}) 1" for x in l)+")))"); body=f"(+ {body} (g a))"
    return "(ns p (:export [main]))\n"+"\n".join(fs)+f"\n(defn- three [n :i64] :i64 (if (= n 0) 3 (three (- n 1))))\n(defn main [] :i64 (let [a (three 5) r {body} w (typed-cap-call :io/write :string :string (string-concat (string-from-i64 r) \"\\n\"))] 0))\n",None if dup else want
bad=stops=0
for i in range(S,S+N):
    s,want=prog(random.Random(i)); open(D+"/p.kotoba","w").write(s); o=D+"/p.out"
    if os.path.exists(o): os.unlink(o)
    if T=="macos":
        e=macbuild.build(C,os.path.abspath(X),D,"p")
        if not e: os.rename(D+"/p.macho",o)
    else:
        q=subprocess.run([C,"compile","p.kotoba","--target",*(("x86_64-linux","--output","p.out","--format","static") if T=="linux" else ("wasm32-wasi","--output","p.out"))],cwd=D,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True); e=(q.stdout+q.stderr)[:200] if q.returncode else None
    if e: bad+=1; print("BAD",i,"compile",e); continue
    os.chmod(o,0o755); q=subprocess.run([o] if T!="wasm" else [X,"--no-warnings",H+"/wasi.mts",o],cwd=D,env={"PATH":"/bin"},pass_fds=[3] if T=="macos" else [],capture_output=True,text=True,errors="replace",timeout=30)
    ok=(q.returncode!=0 and not re.match(r"-?\d+\n",q.stdout)) if want is None else (q.returncode==0 and q.stdout.startswith(f"{want}\n")); stops+=want is None
    if not ok:
        bad+=1; print("BAD",i,want,q.returncode,(q.stdout+q.stderr)[-200:]); open(f"literal-{i}.kotoba","w").write(s)
print(N,"programs,",stops,"with a key given twice,",bad,"wrong"); sys.exit(bad>0)
