"""t2f.py: programs for the T2 passes. prog(seed) -> source text. Kinds cover the limits of the new conditions."""
import random
BIN=["+","-","*","bit-and","bit-or","bit-xor"]; CMP=["<","<=",">",">=","=","not="]
K=[0,1,2,3,7,8,15,16,31,32,63,64,127,128,255,256,1000,4095,4096,4097,65535,65536,-1,-2,-4095,-4096,-4097,2147483647,-2147483648,1<<40,(1<<63)-1,-(1<<63)+1,0x5555555555555555,6148914691236517205]
class F:
    def __init__(s,r,fs): s.r=r; s.fs=fs; s.n=0
    def v(s): s.n+=1; return f"a{s.n}"
    def k(s): return str(s.r.choice(K) if s.r.random()<.7 else s.r.randint(-300,300))
    def a(s,e): return s.r.choice(e) if s.r.random()<.75 else s.k()
    def c(s,e,d=1):
        r=s.r; q=r.random()
        if q<.2: return f"(not {s.c(e,0)})"
        if d and q<.35: return f"({r.choice(['and','or'])} {s.c(e,0)} {s.c(e,0)})"
        return f"({r.choice(CMP)} {s.x(e,d)} {s.a(e)})"
    def x(s,e,d):
        r=s.r
        if d<=0: return s.a(e)
        q=r.random(); X=lambda:s.x(e,d-1)
        if q<.36: return f"({r.choice(BIN)} {X()} {X()})"
        if q<.44: # constant chains for reassociation
            return r.choice([f"(+ (+ {X()} {s.k()}) {s.k()})",f"(- (- {X()} {s.k()}) {s.k()})",f"(i64-shift-left (+ {X()} {s.k()}) {r.randint(0,63)})",f"(* (+ {X()} {s.k()}) {s.k()})",f"(* {s.k()} (- {X()} {s.k()}))",f"(+ {s.k()} (+ {s.k()} {X()}))"])
        if q<.52: return f"({r.choice(['i64-shift-left','i64-shift-right','u64-shift-right'])} {X()} {r.randint(0,63)})"
        if q<.58: return f"({r.choice(['quot','rem'])} {X()} {r.choice([2,3,7,8,10,-3,-8,60,1000,1<<20,(1<<31)-1])})"
        if q<.64: return f"(if {s.c(e)} {X()} {X()})"
        if q<.69: h=1<<r.choice([3,7,15,31]); n=s.v(); m=2*h-1; return f"(let [{n} (bit-and {X()} {m})] (if ({'>=' if r.random()<.5 else '<'} {n} {h}) (- {n} {2*h}) {n}))" if r.random()<.5 else f"(let [{n} (bit-and {X()} {m})] (if (< {n} {h}) {n} (- {n} {2*h})))"
        if q<.74: y=s.x(e,d-1); return f"(+ {y} (* {y} {r.choice([3,5,9])}))"
        if q<.82 and s.fs:
            f,np,t=r.choice(s.fs)
            if t=="I": return f"({f} "+" ".join(s.a(e) for _ in range(np))+")"
        if q<.90: n=s.v(); return f"(let [{n} {X()}] {s.x(e+[n],d-1)})"
        return f"(bit-not {X()})"
    def loop(s,e,nv,d,vec=None):
        r=s.r; i=s.v(); vs=[s.v() for _ in range(nv)]; e2=e+[i]+vs; n=r.choice([3,8,17,100])
        st=[s.x(e2,d) if not vec or r.random()<.6 else f"(+ {r.choice(vs)} (vector-at {vec} (bit-and {i} 7)))" for _ in vs]
        body=f"(recur (inc {i}) {' '.join(st)})"
        if r.random()<.4: body=f"(if {s.c(e2)} {body} (recur (inc {i}) {' '.join(s.x(e2,1) for _ in vs)}))"
        return f"(loop [{i} 0 {' '.join(v+' '+s.a(e) for v in vs)}] (if (>= {i} {n}) {s.x(e2,1)} {body}))"
def pressure(r,name,np,live,call,f):  # `live` values alive at one point
    ps=[f"p{i}" for i in range(np)]; b=[]; e=ps or ["3"]
    vs=[f"w{i}" for i in range(live)]
    for i,v in enumerate(vs): b.append(f"{v} ({r.choice(BIN)} {r.choice(e if i<1 else e+vs[:i])} {r.choice(ps) if ps and r.random()<.6 else (r.choice(vs[:i]) if i else r.randint(2,9))})")
    if call: b.append(f"z ({call} {vs[0]})")
    t="z" if call else "1"
    order=vs[:]; r.shuffle(order)
    for v in order: t=f"({r.choice(['+','bit-xor','-'])} {t} {v})"
    return f"(defn- {name} [{' '.join(p+' :i64' for p in ps)}] :i64 (let [{' '.join(b)}] {t}))"
def prog(seed,kind=None):
    r=random.Random(f"t2:{seed}"); kind=kind or ["mix","mix","mix","press","labels","vec","params","oneblock"][seed%8]; fs=[]; out=[]
    def main(calls):
        o="0"
        for c in calls: o=f"(bit-xor (* {o} 31) {c})"
        out.append(f"(defn main [] :i64 {o})")
    A=lambda n:" ".join(str(r.randint(-99,999)) for _ in range(n))
    if kind=="press":
        out.append("(defn- g0 [x :i64] :i64 (if (> x 5) (loop [i x a 1] (if (< i 1) a (recur (- i 7) (* a i)))) (- x 9)))"); cs=[]
        for j,live in enumerate(r.sample(range(3,34),10)+[22,23,24,25]):
            np=r.choice([0,1,2,6,7,8,9,12]); out.append(pressure(r,f"h{j}",np,live,r.choice([None,None,"g0"]),None)); cs.append(f"(h{j}{' ' if np else ''}{A(np)})")
        main(cs)
    elif kind=="labels":
        n=seed//8%90+20; cs=[]   # chains of ifs: label counts around 63..65 and SIR sizes around 64
        for j in range(3):
            m=r.choice([n,n-1,n+1,1,2,3]); b="x"
            for q in range(m): b=f"(if (= x {q*3}) {q*7+j} {b})" if j%2==0 else f"(bit-xor (if (< x {q}) {q} x) {b})" if q<30 else b
            out.append(f"(defn- l{j} [x :i64] :i64 {b})"); cs.append(f"(l{j} {r.randint(0,99)})")
        main(cs)
    else:
        nf={"mix":r.randint(1,8),"vec":3,"params":9,"oneblock":r.randint(2,8)}[kind]; cs=[]
        for j in range(nf):
            np=j if kind=="params" else r.choice([0,1,1,2,3,4,7,8]); g=F(r,fs if r.random()<.6 else []); ps=[f"p{i}" for i in range(np)]; e=ps or ["17"]; vec=None; pre=""
            if kind=="oneblock":
                b=[]; e2=e[:]
                for _ in range(r.randint(0,14)): v=g.v(); b.append(f"{v} ({r.choice(BIN)} {g.a(e2)} {g.a(e2)})"); e2.append(v)
                t=f"(let [{' '.join(b)}] {g.x(e2[-3:],1)})" if b else g.a(e)
            elif kind=="vec" or r.random()<.2:
                vec="v"; t=f"(let [v (vector-assoc! (vector-alloc 16) {r.randint(0,9)} {g.a(e)}) q {g.loop(e,r.randint(1,3),1,'v')} u (vector-assoc! v (bit-and q 15) {g.x(e+['q'],1)})] (+ (vector-at u 3) (+ (vector-at u (bit-and q 7)) (vector-count u))))"
            elif r.random()<.45: t=g.loop(e,r.randint(1,9),r.randint(1,2))
            else: t=g.x(e,r.randint(1,4))
            out.append(f"(defn- f{j} [{' '.join(p+' :i64' for p in ps)}] :i64 {t})"); fs.append((f"f{j}",np,"I")); cs.append(f"(f{j}{' ' if np else ''}{A(np)})")
        main(cs)
    return "\n".join(out)+"\n"
if __name__=="__main__":
    import sys; print(prog(int(sys.argv[1])))
