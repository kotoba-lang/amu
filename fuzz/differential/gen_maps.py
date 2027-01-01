"""Random programs that make, change, pass and drop small and large maps and sets of strings (KOTOBA-1071, KOTOBA-1086).

prog(seed) answers the program and its result. Memory that a map or a string of it still needs must not be released; between the
steps `noise` fills the memory that was released. Types: i a number (0 .. 9999), s a string, m [:map :i64 :string], q [:set :string].
An expression is (text, function of the variables); the function is the model.
"""
import random
T={"i":":i64","s":":string","m":"[:map :i64 :string]","q":"[:set :string]"}
HEAD=f"""(ns t (:export [main]))
(defn- md [x :i64 n :i64] :i64 (- x (* n (quot x n))))
(defn- cut [s :string] :string (if (> (string-length s) 24) (string-from-i64 (string-length s)) s))
(defn- mkm [n :i64 b :i64] {T['m']} (loop [i 0 m (typed-map-new {T['m']})] (if (= i n) m (recur (+ i 1) (assoc m i (string-from-i64 (+ b i)))))))
(defn- mkq [n :i64 b :i64] {T['q']} (loop [i 0 q (typed-set-new {T['q']})] (if (= i n) q (recur (+ i 1) (conj q (string-from-i64 (+ b i)))))))
(defn- item [q {T['q']} i :i64] :string (if (= (count q) 0) "none" (nth q (md i (count q)))))
(defn- keyat [m {T['m']} i :i64] :i64 (let [k (keys m)] (if (= (count k) 0) 0 (nth k (md i (count k))))))
(defn- valat [m {T['m']} i :i64] :string (let [k (vals m)] (if (= (count k) 0) "none" (nth k (md i (count k))))))
(defn- noise [n :i64] :i64 (loop [i 0 t 0] (if (= i n) t (recur (+ i 1) (+ t (string-length (string-concat (string-from-i64 i) "zzzz")) (vector-count [i i i]))))))
(defn- ds [s :string] :i64 (loop [i 0 t 7] (if (= i (string-length s)) t (recur (+ i 1) (md (+ (* t 31) (string-code-point-at s i)) 9973)))))
(defn- dm [m {T['m']}] :i64 (loop [i 0 t (count m)] (if (>= i (count m)) t (recur (+ i 1) (md (+ (* t 31) (keyat m i) (ds (valat m i))) 9973)))))
(defn- dq [q {T['q']}] :i64 (loop [i 0 t (count q)] (if (>= i (count q)) t (recur (+ i 1) (md (+ (* t 31) (ds (nth q i))) 9973)))))"""
def ds(s):
    t=7
    for c in s: t=(t*31+ord(c))%9973
    return t
def dm(m):
    t=len(m)
    for k in sorted(m): t=(t*31+k+ds(m[k]))%9973
    return t
def dq(q):
    t=len(q)
    for x in sorted(q): t=(t*31+ds(x))%9973
    return t
D={"i":("(md {} 9973)",lambda x:x%9973),"s":("(ds {})",ds),"m":("(dm {})",dm),"q":("(dq {})",dq)}
def cut(s): return str(len(s)) if len(s)>24 else s
class G:
    def __init__(s,r): s.r=r; s.n=0; s.fns=[]
    def nm(s): s.n+=1; return f"v{s.n}"
    def e(s,t,d,env):
        r=s.r; own=[n for n,u in env if u==t]
        if own and r.random()<(.75 if d<=0 else .3): n=r.choice(own); return n,lambda E:E[n]
        if d<=0:
            k=r.randint(0,80); b=r.randint(1000,9000)
            return {"i":(str(k),lambda E:k),"s":(f"(string-from-i64 {b})",lambda E:str(b)),"m":(f"(mkm {k} {b})",lambda E:{i:str(b+i) for i in range(k)}),
                    "q":(f"(mkq {k} {b})",lambda E:frozenset(str(b+i) for i in range(k)))}[t]
        d-=1; c=r.random(); f=[x for x in s.fns if x[2]==t]
        if f and c<.2:
            name,ps,_,body=r.choice(f); a=[s.e(p,d-1,env) for _,p in ps]
            return f"({name} {' '.join(x for x,_ in a)})",lambda E:body({n:g(E) for (n,_),(_,g) in zip(ps,a)})
        if c<.35:
            (a,fa),(b,fb),(x,fx),(y,fy)=s.e("i",d-1,env),s.e("i",d-1,env),s.e(t,d,env),s.e(t,d,env)
            return f"(if (< {a} {b}) {x} {y})",lambda E:fx(E) if fa(E)<fb(E) else fy(E)
        if c<.5: return s.let(t,d,env)
        if c<.6 and d>0: return s.loop(t,d,env)
        k=r.randrange(5 if t=="s" else 4); k=1 if k==4 else k; (i,fi),(j,fj)=s.e("i",d-1,env),s.e("i",d-1,env)
        if t=="i":
            if k==0: return f"(md (+ {i} {j}) 97)",lambda E:(fi(E)+fj(E))%97
            u="smq"[k-1]; x,fx=s.e(u,d,env); return f"(md ({dict(s='string-length',m='count',q='count')[u]} {x}) 97)",lambda E:len(fx(E))%97
        if t=="s":
            if k==0: (x,fx),(y,fy)=s.e("s",d,env),s.e("s",d,env); return f"(cut (string-concat {x} {y}))",lambda E:cut(fx(E)+fy(E))
            if k==1: (x,fx),(y,fy)=s.e("m",d,env),s.e("s",0,env); return f"(get {x} {i} {y})",lambda E:(lambda m,n,z:m.get(n,z))(fx(E),fi(E),fy(E))
            if k==2: x,fx=s.e("m",d,env); return f"(valat {x} {i})",lambda E:(lambda m,n:m[sorted(m)[n%len(m)]] if m else "none")(fx(E),fi(E))
            x,fx=s.e("q",d,env); return f"(item {x} {i})",lambda E:(lambda q,n:sorted(q)[n%len(q)] if q else "none")(fx(E),fi(E))
        if t=="m":
            x,fx=s.e("m",d,env)
            if k==0: return f"(dissoc {x} {i})",lambda E:(lambda m,n:{a:b for a,b in m.items() if a!=n})(fx(E),fi(E))
            y,fy=s.e("s",d,env); return f"(assoc {x} {i} {y})",lambda E:(lambda m,n,z:{**m,n:z})(fx(E),fi(E),fy(E))
        (x,fx),(y,fy)=s.e("q",d,env),s.e("s",d,env)
        return f"(conj {x} {y})",lambda E:(lambda q,z:q|{z})(fx(E),fy(E))
    def let(s,t,d,env):
        env=list(env); bs=[]
        for _ in range(s.r.randint(1,3)):
            u=s.r.choice("ismmqs"); x,f=s.e(u,d-1,env); n=s.nm(); bs.append((n,x,f)); env.append((n,u))
        z=s.nm(); x,f=s.e(t,d-1,env)
        def run(E):
            E=dict(E)
            for n,_,g in bs: E[n]=g(E)
            return f(E)
        return f"(let [{' '.join(f'{n} {b}' for n,b,_ in bs)} {z} (noise {s.r.randint(1,30)})] {x})",run
    def loop(s,t,d,env):
        c=s.nm(); k=s.r.randint(1,5); us=[t]+[s.r.choice("smq") for _ in range(s.r.randint(0,2))]; ns=[s.nm() for _ in us]
        ini=[s.e(u,d-1,env) for u in us]; inner=env+[(c,"i")]+list(zip(ns,us)); nx=[s.e(u,d-1,inner) for u in us]
        def run(E):
            E={**E,c:0,**{n:f(E) for n,(_,f) in zip(ns,ini)}}
            while E[c]!=k: E={**E,c:E[c]+1,**{n:f(E) for n,(_,f) in zip(ns,nx)}}
            return E[ns[0]]
        return f"(loop [{c} 0 {' '.join(f'{n} {x}' for n,(x,_) in zip(ns,ini))}] (if (= {c} {k}) {ns[0]} (recur (+ {c} 1) {' '.join(x for x,_ in nx)})))",run
def prog(seed):
    r=random.Random(f"mapfree:{seed}"); g=G(r); out=[HEAD]
    for k in range(6):
        ps=[(g.nm(),r.choice("ismmqs")) for _ in range(r.randint(1,4))]; t=r.choice("smmqs"); x,f=g.e(t,r.randint(2,4),ps)
        out.append(f"(defn- f{k} [{' '.join(f'{n} {T[u]}' for n,u in ps)}] {T[t]} {x})"); g.fns.append((f"f{k}",ps,t,f))
    env=[]; b=[]; E={}; h=0
    for n in range(8):
        t=r.choice("smq"); x,f=g.e(t,r.randint(1,3),env); v=g.nm(); E[v]=f(E); env.append((v,t)); b.append(f"{v} {x} n{n} (noise 40)")
    tot=[]
    for v,t in env: tot.append(D[t][0].format(v)); h+=D[t][1](E[v])
    out.append(f"(defn main [] :i64 (let [{' '.join(b)}] (+ {' '.join(tot)})))"); return "\n".join(out)+"\n",str(h)
