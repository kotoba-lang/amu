"""Random loops whose if-arms are recur calls that copy, swap and reorder loop variables (integers, floats, vectors,
records, nested loops, let inside an arm), with the result worked out here in Python. prog(seed) -> (source, result)."""
import random,struct
M=1<<64
w=lambda x:(lambda y:y-M if y>>63 else y)(x&(M-1))
OPS={"+":lambda a,b:w(a+b),"-":lambda a,b:w(a-b),"*":lambda a,b:w(a*b),"bit-and":lambda a,b:a&b,"bit-or":lambda a,b:a|b,"bit-xor":lambda a,b:a^b}
CM={"=":lambda a,b:a==b,"<":lambda a,b:a<b,">":lambda a,b:a>b,"<=":lambda a,b:a<=b,">=":lambda a,b:a>=b}
def ftxt(k): return f"(f64-from-bits {k})"
# expr trees: ("v",name) ("k",int) ("b",op,a,b)
def tx(e): return e[1] if e[0]=="v" else str(e[1]) if e[0]=="k" else f"({e[1]} {tx(e[2])} {tx(e[3])})"
def ev(e,E): return E[e[1]] if e[0]=="v" else e[1] if e[0]=="k" else OPS[e[1]](ev(e[2],E),ev(e[3],E))
class G:
    def __init__(s,r): s.r=r; s.n=0
    def nm(s,p): s.n+=1; return f"{p}{s.n}"
    def k(s): return s.r.choice([0,1,-1,2,3,5,7,-8,100,2147483647,2147483648,-2147483649,w(s.r.getrandbits(64))])
    def ex(s,vs,d):
        r=s.r
        if d==0 or r.random()<.45: return ("v",r.choice(vs)) if vs and r.random()<.85 else ("k",s.k())
        return ("b",r.choice(list(OPS)),s.ex(vs,d-1),s.ex(vs,d-1))
    def sub(s,e,m,p):
        if e[0]=="v" and e[1] in m and s.r.random()<p: return ("v",m[e[1]])
        if e[0]=="b": return ("b",e[1],s.sub(e[2],m,p),s.sub(e[3],m,p))
        return e
    def cond(s,vs,d=2):
        r=s.r;c=r.random()
        if d==0 or c<.6: return ("c",r.choice(list(CM)),s.ex(vs,1),s.ex(vs,1))
        if c<.7: return ("not",s.cond(vs,d-1))
        return (r.choice(["and","or"]),s.cond(vs,d-1),s.cond(vs,d-1))
def ctx(c): return f"({c[1]} {tx(c[2])} {tx(c[3])})" if c[0]=="c" else f"(not {ctx(c[1])})" if c[0]=="not" else f"({c[0]} {ctx(c[1])} {ctx(c[2])})"
def cev(c,E):
    if c[0]=="c": return CM[c[1]](ev(c[2],E),ev(c[3],E))
    if c[0]=="not": return not cev(c[1],E)
    return (cev(c[1],E) and cev(c[2],E)) if c[0]=="and" else (cev(c[1],E) or cev(c[2],E))
def loop(g,outer,depth):
    """returns text, fn(E)->int ; outer = {type:[names]}"""
    r=g.r; i=g.nm("i"); N=r.randint(1,12); K=r.choice([1,2,2,3,3,4,5,8,14]) if r.random()<.95 else r.choice([11,13,15])
    T=[r.choice("IIIIIFVR") if r.random()<.4 else "I" for _ in range(K)]; V=[g.nm("x") for _ in range(K)]
    allv={t:list(outer.get(t,[])) for t in "IFVR"}; init=[]
    for t in T: init.append(g.ex(allv["I"],1) if t=="I" else ("v",g.r.choice(allv[t])) )
    I2={t:allv[t]+[v for v,q in zip(V,T) if q==t] for t in "IFVR"}; I2["I"].append(i)
    def arm():
        return [(g.ex(I2["I"],r.choice([0,0,1,2])) if t=="I" else ("v",r.choice(I2[t]))) for t in T]
    def perm(a):
        m={}
        for t in "IFVR":
            L=I2[t]
            for _ in range(r.randint(1,3)):
                if len(L)>1:
                    x,y=r.sample(L,2); m[x]=y
                    if r.random()<.3: m[y]=x
        p=r.choice([1,1,.6]); return [g.sub(e,m,p) for e in a]
    inner=loop(g,I2,depth-1) if depth>0 and r.random()<.35 else None
    pos=r.choice(["z","arg","let"]) if inner else None
    lv=g.nm("l") if pos=="let" else None
    if lv: I2["I"].append(lv)
    lt=g.nm("t") if r.random()<.3 else None; le=g.ex(I2["I"],1); base=list(I2["I"])
    if lt: I2["I"].append(lt)
    A=arm(); step=lambda a:a
    def tree(d):
        q=r.random()
        if d==0 or q<.25:
            return ("r",perm(A) if r.random()<.85 else arm(),le if r.random()<.6 else g.ex(base,1))
        return ("i",g.cond(base,r.choice([0,0,1,2])),tree(d-1),tree(d-1))
    B=("i",g.cond(base,r.choice([0,0,1,2])),tree(r.randint(0,2)),tree(r.randint(0,1)))
    ai=r.randrange(K) if pos=="arg" and "I" in T else None
    if ai is not None:
        while T[ai]!="I": ai=(ai+1)%K
    def rt(t):
        if t[0]=="r":
            return (f"(let [{lt} {tx(t[2])}] " if lt else "")+f"(recur (+ {i} 1) "+" ".join((f"(+ {tx(e)} {inner[0]})" if j==ai else tx(e)) for j,e in enumerate(t[1]))+("))" if lt else ")")
        return f"(if {ctx(t[1])} {rt(t[2])} {rt(t[3])})"
    zs=[v for v in I2["I"] if v not in (lv,lt)]; z="0"
    ss=r.sample(zs,min(len(zs),12))
    fl=[v for v in I2["F"]][:6]; vl=I2["V"][-5:]; rl=I2["R"][-5:]
    for v in ss: z=f"(+ (* {z} 31) {v})"
    for v in fl: z=f"(bit-xor (* {z} 7) (f64-to-bits {v}))"
    for v in vl: z=f"(+ (* {z} 13) (vector-at {v} 1))"
    for v in rl: z=f"(+ (* {z} 17) (:a {v}))"
    if pos=="z": z=f"(+ {z} {inner[0]})"
    body=rt(B)
    if lv: body=f"(let [{lv} {inner[0]}] {body})"
    text=f"(loop [{i} 0 {' '.join(v+' '+tx(e) for v,e in zip(V,init))}] (if (>= {i} {N}) {z} {body}))"
    def f(E):
        E=dict(E); E[i]=0; vals=[ev(e,E) for e in init]; E.update(zip(V,vals))
        while E[i]<N:
            if lv: E[lv]=inner[1](E)
            t=B
            while t[0]=="i": t=t[2] if cev(t[1],E) else t[3]
            if lt: E[lt]=ev(t[2],E)
            nv=[(w(ev(e,E)+inner[1](E)) if j==ai else ev(e,E)) for j,e in enumerate(t[1])]
            E.update(zip(V,nv)); E[i]+=1
        h=0
        for v in ss: h=w(h*31+E[v])
        for v in fl: h=w(h*7)^E[v]
        for v in vl: h=w(w(h*13)+E[v][1])
        for v in rl: h=w(w(h*17)+E[v])
        if pos=="z": h=w(h+inner[1](E))
        return h
    return text,f
def prog(seed):
    r=random.Random(seed); g=G(r); out=["(ns t (:export [main]))","(defrecord R [a :i64])"]; calls=[]
    for q in range(8):
        ps=[g.nm("p") for _ in range(r.randint(1,4))]; o={"I":list(ps)}; b=[]; base={}
        for t in "FVR":
            o[t]=[]
            for _ in range(2):
                n=g.nm(t.lower()); k=g.k() if t!="F" else struct.unpack("<q",struct.pack("<d",r.choice([0.,1.5,-2.25,1e300,3.])))[0]
                b.append(f"{n} "+(ftxt(k) if t=="F" else f"[7 {k} 9]" if t=="V" else f"(->R {k})")); base[n]=k if t!="V" else [7,k,9]; o[t].append(n)
        q3=g.nm("q"); o["I"].append(q3); b.append(f"{q3} (* {ps[0]} 3)")
        ext={}
        if r.random()<.35:
            for _ in range(r.randint(40,62)): n=g.nm("q"); k2=g.k(); b.append(f"{n} (+ {ps[0]} {k2})"); ext[n]=k2; o["I"].append(n)
        r.shuffle(o["I"])
        t,f=loop(g,o,r.choice([0,1,1,2])); twice=r.random()<.25
        text=f"(+ {t} (* 5 {t}))" if twice else t
        out.append(f"(defn- f{q} [{' '.join(p+' :i64' for p in ps)}] :i64 (let [{' '.join(b)}] {text}))")
        def fn(*a,f=f,ps=ps,base=base,qn=q3,ext=ext,twice=twice):
            E=dict(zip(ps,a)); E.update(base); E[qn]=w(a[0]*3); E.update({n:w(a[0]+k) for n,k in ext.items()}); v=f(E); return w(v+5*v) if twice else v
        for _ in range(4): calls.append((f"f{q}",fn,[g.k() for _ in ps]))
    h=0; bs=[]
    for i,(n,fn,a) in enumerate(calls):
        h=w(h*31+fn(*a)); bs.append(f"h{i+1} (+ (* h{i} 31) ({n} {' '.join(map(str,a))}))")
    out.append(f"(defn main [] :i64 (let [h0 0 {' '.join(bs)}] h{len(calls)}))"); return "\n".join(out)+"\n",h
