"""Random operations on maps and sets, compiled by Amu, compared with Python dictionaries (KOTOBA-1086). See README.md.
model.py --compiler C --target x86_64-linux|macos|wasm --seed N --count N [--jobs N] [--ops N] [--seqs N] [--keep DIR]
One program runs --seqs sequences of --ops operations over four versions of a map or set and gives one number for all."""
import argparse,os,subprocess,sys,tempfile,concurrent.futures as cf,functools,time,collections
M=2**64
def s64(x): x%=M; return x-M if x>=2**63 else x
def lcg(x): return (x*6364136223846793005+1442695040888963407)%M
KEYS={ # name: (type, kotoba key of number k in universe U, python key, digest of a key in kotoba, python)
 "asc":(":i64","k",lambda k,U:k),
 "neg":(":i64","(- k (quot U 2))",lambda k,U:k-U//2),
 "ext":(":i64","(cond (= k 0) -9223372036854775808 (= k 1) 9223372036854775807 :else (* (- k (quot U 2)) 4611686018427387))",lambda k,U:-2**63 if k==0 else 2**63-1 if k==1 else s64((k-U//2)*4611686018427387)),
 "mix":(":i64","(* k 7046029254386353131)",lambda k,U:s64(k*7046029254386353131)),
 "str":(":string","(if (= k 0) \"\" (string-from-i64 k))",lambda k,U:b"" if k==0 else str(k).encode()),
 "pre":(":string","(cond (= k 0) \"\" (= k 1) \"prefix-prefix-\" (= k 2) \"\u00e9\" :else (string-concat \"prefix-prefix-\" (string-from-i64 k)))",lambda k,U:[b"",b"prefix-prefix-","\u00e9".encode()][k] if k<3 else b"prefix-prefix-%d"%k),
 "vec":(":vector-i64","(if (= 0 (bit-and k 3)) [k] [(bit-and k 3) (quot k 4)])",lambda k,U:(k,) if k&3==0 else (k&3,k//4)),
 "lst":("[:list :string]","(typed-list-new [:list :string] (string-from-i64 (bit-and k 7)) (string-from-i64 k))",lambda k,U:(str(k&7).encode(),str(k).encode())),
 # a map as a key: 30 to 33 entries, so small and large ones meet
 "map":("[:map :i64 :i64]","(let [n (+ 30 (bit-and k 3))] (loop [i 0 m (typed-map-new [:map :i64 :i64])] (if (= i n) m (recur (+ i 1) (assoc m (* i 3) (if (= i (rem k n)) k 1))))))",
        lambda k,U:tuple(x for i in range(30+(k&3)) for x in (i*3,k if i==k%(30+(k&3)) else 1))),
}
VALS={"i64":(":i64","(+ k (* 1000 i))",lambda k,i:k+1000*i,"v",lambda v:v),
 "str":(":string","(string-concat (string-from-i64 k) (string-from-i64 i))",lambda k,i:str(k)+str(i),"(dstr v)",lambda v:dstr(v.encode())),
 "opt":("[:option :i64]","(if (= 0 (bit-and i 1)) (option-none-of [:option :i64]) (option-some-of [:option :i64] k))",lambda k,i:None if i&1==0 else k,"(option-or v -7)",lambda v:-7 if v is None else v),
 "rec":("[:record :model/Pt [[:x :i64] [:y :i64]]]","(->Pt k i)",lambda k,i:(k,i),"(+ (:x v) (* 7 (:y v)))",lambda v:v[0]+7*v[1]),
 "nest":("[:map :i64 :i64]","(assoc (assoc (typed-map-new [:map :i64 :i64]) i k) (+ i 1) 5)",lambda k,i:{i:k,i+1:5},"(+ (count v) (reduce + 0 (__v (vals v))))",lambda v:2+sum(v.values()))}
def dstr(b): 
    h=len(b); s=b.decode(); i=0
    for ch in s: h=s64(h*31+ord(ch))
    return h
def order(k):   # as 30-lower: collection keys by count, then by word
    return (len(k),k) if isinstance(k,tuple) else k
def prog(kind,vk,U,seqs,ops,seed0,mode):
    KT,kx,_=KEYS[kind]; isset=mode=="set"; coll=kind in("vec","lst","map")
    VT,vx,_,vd,_=VALS[vk]; T="[:set %s]"%KT if isset else "[:map %s %s]"%(KT,VT)
    dk={"i64":"k","string":"(dstr k)"}.get(KT[1:],"0")
    eq= isset or vk in("i64","str")
    P=['(ns model (:export [main]))']
    if vk=="rec": P.append("(defrecord Pt [x :i64 y :i64])")
    P.append("(def U %d)"%U)
    P.append("(defn- dstr [s :string] :i64 (let [n (string-byte-length s)] (loop [i 0 h n] (if (>= i n) h (let [c (string-code-point-at s i)] (recur (+ i (cond (< c 128) 1 (< c 2048) 2 (< c 65536) 3 :else 4)) (+ (* h 31) c)))))))")
    P.append("(defn- nx [x :i64] :i64 (+ (* x 6364136223846793005) 1442695040888963407))\n(defn- hi [x :i64 n :i64] :i64 (rem (u64-shift-right x 33) n))")
    P.append("(defn- key [k :i64] %s %s)"%(KT,kx))
    if vk=="nest" and not isset: P.append("(defn- __sumv [l [:list :i64]] :i64 (loop [i 0 s 0] (if (>= i (count l)) s (recur (+ i 1) (+ s (nth l i))))))")
    vd=vd.replace("(reduce + 0 (__v (vals v)))","(__sumv (vals v))")
    if not isset: P.append("(defn- val [k :i64 i :i64] %s %s)\n(defn- dval [v %s] :i64 %s)"%(VT,vx,VT,vd))
    if isset:
        put,dele="(conj m (key k))","(disj m (key k))"; has="(if (typed-set-contains %s m (key k)) 1 0)"%T; get="(if (contains? m (key k)) 3 5)"; new="(typed-set-new %s)"%T
        eqf="(typed-set-equal %s a b)"%T
        walk="(reduce (fn [h k] (+ (* h 31) %s)) (count m) m)"%dk if not coll else "(count m)"
        nth="(loop [i 0 h h] (if (>= i (count m)) h (recur (+ i 1) (let [k (nth m i)] (+ (* h 31) %s)))))"%dk if not coll else "h"
        reb="(loop [i (- (count m) 1) r %s] (if (< i 0) r (recur (- i 1) (conj r (nth m i)))))"%new if not coll else "m"
    else:
        put,dele="(assoc m (key k) (val k i))","(dissoc m (key k))"; has="(if (contains? m (key k)) 1 0)"
        get="(+ (dval (get m (key k) (val 1 1))) (option-match %s (get m (key k)) 11 v (dval v)))"%("[:option %s]"%VT); new="(typed-map-new %s)"%T
        eqf="(typed-map-equal %s a b)"%T
        walk="(let [ks (keys m) vs (vals m)] (loop [i 0 h (count m)] (if (>= i (count ks)) (+ h (* 3 (count vs))) (recur (+ i 1) (let [k (nth ks i)] (+ (* h 31) (+ %s (dval (nth vs i)))))))))"%dk if not coll else "(count m)"
        nth="h"
        reb="(let [ks (keys m) vs (vals m)] (loop [i (- (count m) 1) r %s] (if (< i 0) r (recur (- i 1) (assoc r (nth ks i) (nth vs i))))))"%new if not coll else "m"
    P.append("(defn- put [m %s k :i64 i :i64] %s %s)\n(defn- del [m %s k :i64] %s %s)\n(defn- probe [m %s k :i64] :i64 (+ %s (* 5 %s)))\n(defn- walk [m %s] :i64 (let [h %s] %s))"%(T,T,put,T,T,dele,T,has,get,T,walk,nth))
    P.append("(defn- same [a %s b %s] :i64 %s)\n(defn- rebuild [m %s] %s %s)"%(T,T,"(if %s 1 0)"%eqf if eq else "2",T,T,reb))
    if not isset and vk=="i64": P.append("(defn- mw [a %s b %s] %s (merge-with (fn [x y] (+ (* x 3) y)) a b))"%(T,T,T))
    else: P.append("(defn- mw [a %s b %s] %s a)"%(T,T,T))
    P.append("(defn- pick [w :i64 a %s b %s c %s d %s] %s (cond (= w 0) a (= w 1) b (= w 2) c :else d))"%(T,T,T,T,T))
    # one step: source version s, destination t; op by the wish to grow or to shrink
    P.append("""(defn- step [m %s o %s x :i64 i :i64] %s
  (let [k (hi x U) q (hi (nx x) 100) grow (< (rem (quot i GROW) 2) 1)]
    (cond (= q 0) (rebuild m) (= q 1) (mw m o)
          (< q (if grow 80 25)) (put m k i)
          (< q 97) (del m k)
          :else o)))"""%(T,T,T))
    P.append("""(defn- seqn [seed :i64 ops :i64] :i64
  (loop [i 0 x (nx seed) h 0 a E b E c E d E]
    (if (>= i ops) (+ h (walk a) (* 3 (walk b)) (* 5 (walk c)) (* 7 (walk d)) (same a (rebuild a)) (same a b))
      (let [s (hi (nx (nx x)) 16) t (if (< s 13) 0 (- s 12))
            m (pick (hi (nx (nx (nx x))) 40) a b c d)
            m1 (if (< (hi (nx (nx (nx x))) 40) 4) m a)
            r (step m1 b x i)
            h1 (+ (* h 31) (count r) (probe r (hi x U)) (probe r (hi (nx (nx x)) U)) (* 7 (same r a))
                  (if (= 0 (bit-and i 63)) (+ (walk r) (walk c)) 0))]
        (recur (+ i 1) (nx x) h1 (if (= t 0) r a) (if (= t 1) r b) (if (= t 2) r c) (if (= t 3) r d))))))""".replace("E ",new+" ").replace("E]",new+"]"))
    P.append("(defn main [] :i64 (loop [j 0 h 0] (if (>= j %d) h (recur (+ j 1) (+ (* h 1000003) (seqn (+ j %d) %d))))))"%(seqs,seed0,ops))
    return "\n".join(P)
def model(kind,vk,U,seqs,ops,seed0,mode,GROW):
    kf=KEYS[kind][2]; isset=mode=="set"; vf=VALS[vk][2]; vd=VALS[vk][4]; coll=kind in("vec","lst","map"); eq=isset or vk in("i64","str")
    key=functools.lru_cache(None)(lambda k:kf(k,U)); dk=(lambda k:dstr(k)) if KEYS[kind][0]==":string" else (lambda k:k) if KEYS[kind][0]==":i64" else (lambda k:0)
    hi=lambda x,n:(x>>33)%n
    def walk(m):
        h=len(m)
        if coll: return h
        for k in sorted(m): h=s64(h*31+dk(k)+(0 if isset else vd(m[k])))
        if not isset: return s64(h+3*len(m))
        for k in sorted(m): h=s64(h*31+dk(k))
        return h
    def probe(m,k):
        k=key(k); has=k in m
        if isset: return (1 if has else 0)+5*(3 if has else 5)
        return (1 if has else 0)+5*(vd(m[k] if has else vf(1,1))+(vd(m[k]) if has else 11))
    def one(seed):
        a=b=c=d={}; x=lcg(seed%M); h=0; big=0
        for i in range(ops):
            s=hi(lcg(lcg(x)),16); t=0 if s<13 else s-12; z=hi(lcg(lcg(lcg(x))),40); m=(a,b,c,d)[z] if z<4 else a
            k=hi(x,U); q=hi(lcg(x),100); grow=(i//GROW)%2<1
            if q==0: r=m
            elif q==1:
                r=m
                if not isset and vk=="i64":
                    r=dict(m)
                    for kk,v in b.items(): r[kk]=s64(r[kk]*3+v) if kk in r else v
            elif q<(80 if grow else 25): r=dict(m); r[key(k)]=(1 if isset and key(k) in r else 0) if isset else vf(k,i)
            elif q<97: r=dict(m); r.pop(key(k),None)
            else: r=b
            if isset: same=1 if r.keys()==a.keys() else 0
            else: same=(1 if r==a else 0)
            h=s64(h*31+len(r)+probe(r,hi(x,U))+probe(r,hi(lcg(lcg(x)),U))+7*(same if eq else 2)+((walk(r)+walk(c)) if i&63==0 else 0))
            if t==0:a=r
            elif t==1:b=r
            elif t==2:c=r
            else:d=r
            x=lcg(x); big=max(big,len(r))
        sab=(1 if (a.keys()==b.keys() if isset else a==b) else 0) if eq else 2
        return s64(h+walk(a)+3*walk(b)+5*walk(c)+7*walk(d)+(1 if eq else 2)+sab),big
    H=0;B=0
    for j in range(seqs): r,b=one(j+seed0); H=s64(H*1000003+r); B=max(B,b)
    return H,B
LARGE=None
def main():
    A=argparse.ArgumentParser(); A.add_argument("--compiler",required=True); A.add_argument("--target",default="x86_64-linux"); A.add_argument("--seed",type=int,default=0); A.add_argument("--count",type=int,default=100)
    A.add_argument("--jobs",type=int,default=2); A.add_argument("--ops",type=int,default=300); A.add_argument("--seqs",type=int,default=20); A.add_argument("--keep",default="model-failed"); A.add_argument("--node",default="node"); A.add_argument("--wasi",default=os.path.join(os.path.dirname(os.path.abspath(__file__)),"wasi.mts")); A.add_argument("--packager")
    o=A.parse_args(); C=os.path.abspath(o.compiler); P=o.packager and os.path.abspath(o.packager); W=os.path.abspath(o.wasi); D=tempfile.mkdtemp(prefix="amu1086-"); S=collections.Counter(); t0=time.time()
    if o.target=="macos":
        global macbuild; import macbuild; macbuild.fd3(D)
    def one(n):
        import random; R=random.Random(n); mode=R.choice(["map","map","set"]); kind=R.choice(list(KEYS)); vk=R.choice(list(VALS)) if mode=="map" else "i64"
        U=R.choice([5,8,34,36,40,64,70,80,150,400]+([1500] if kind!="map" else [])); GROW=R.choice([U,2*U,3*U]); ops=o.ops if U<1000 else o.ops*(6 if o.target!='wasm' else 4); seqs=o.seqs if kind!="map" else 1; seqs=seqs if U<1000 else max(1,seqs//6)
        if o.target=="wasm": seqs=max(1,seqs//6); ops=ops//8 if kind=="map" else ops
        if LARGE: mode,kind,vk,U,ops,sd=LARGE[2](R,o); seqs=1
        src=LARGE[0](kind,vk,U,ops,sd,mode) if LARGE else prog(kind,vk,U,seqs,ops,n*1000,mode).replace("GROW",str(GROW)); f=f"{D}/{n}"; open(f+".kotoba","w").write(src); name=f"{n}.kotoba"
        env={"PATH":"/usr/bin:/bin","HOME":D}
        if o.target=="macos": pass
        elif o.target=="wasm": a=[C,"compile",name,"--target","wasm32-wasi","--output",f"{n}.out"]; env["KEXE_CAP_RESOURCES_35"]=D
        else: a=[C,"compile",name,"--target","x86_64-linux","--output",f"{n}.out","--format","static"]; env["KEXE_CAP_RESOURCES_35"]=D
        if o.target!="x86_64-linux": src=src.replace("(defn main [] :i64","(defn- run1 [] :i64")+'\n(defn main [] :i64 (let [r (run1) w (typed-cap-call :io/write :string :string (string-concat (string-from-i64 r) "\\n"))] 0))'; open(f+".kotoba","w").write(src)
        if o.target=="macos":
            import types; e=macbuild.build(C,P,D,str(n)); r=types.SimpleNamespace(returncode=1 if e else 0,stdout=e or "",stderr="")
            if not e: os.rename(f+".macho",f+".out")
        else: r=subprocess.run(a,cwd=D,env=env,capture_output=True,text=True,errors="replace")
        want,big=LARGE[1](kind,vk,U,ops,sd,mode) if LARGE else model(kind,vk,U,seqs,ops,n*1000,mode,GROW); got=None; txt=""
        if r.returncode==0:
            os.chmod(f+".out",0o755); e={"KEXE_STRUCTURED_REPORT":"1"} if o.target=="x86_64-linux" else {}
            cmd=[f+".out"] if o.target!="wasm" else [o.node,"--no-warnings",W,f+".out"]
            try: q=subprocess.run(cmd,pass_fds=[3] if o.target=="macos" else [],env={**env,**e},cwd=D,capture_output=True,text=True,errors="replace",timeout=20); txt=(f"exit {q.returncode} "+q.stdout+q.stderr)[-300:]
            except subprocess.TimeoutExpired: txt="timeout"
            import re; m=re.search(r":status :ok :result (-?\d+)",txt) if o.target=="x86_64-linux" else re.match(r"exit 0 (-?\d+)\n",txt); got=int(m[1]) if m else None
        else: txt=(r.stdout+r.stderr)[-300:]
        ok=got==want
        if not ok: os.makedirs(o.keep,exist_ok=True); open(f"{o.keep}/{n}.kotoba","w").write(src)
        for x in(".out",".kotoba",".raw",".kseed"):
            if os.path.exists(f+x): os.unlink(f+x)
        return ok,n,mode,kind,vk,U,seqs,big,want,got,txt
    with cf.ThreadPoolExecutor(o.jobs) as ex:
        for ok,n,*k in ex.map(one,range(o.seed,o.seed+o.count)):
            S["ok" if ok else "bad"]+=1; S["sequences"]+=k[4]; big=k[5]; big=max(big) if LARGE else big; S["size>31" if big>32 else "size<=32"]+=1
            if not ok and S["bad"]<=8: print("BAD",n,k,flush=True)
    os.rmdir(D); print(dict(S),round(time.time()-t0,1),"s"); sys.exit(1 if S["bad"] else 0)
if __name__=="__main__": main()
