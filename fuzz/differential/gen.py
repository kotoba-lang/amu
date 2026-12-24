"""Random Kotoba programs with an independent evaluator (amu#2002).

prog(seed, mode) returns (source, expected), where expected is the decimal result of main or "TRAP". The evaluator is
built next to the text and never looks at the compiler. The same seed and mode always give the same program.

Modes: general   arithmetic, shifts, comparisons, let, if, loop/recur, private calls, vectors
       vector    the same, with most expressions vector-assoc chains, including reads of an older version
       trap      quot by zero, quot overflow and out-of-range indexes may stop the program
       diamond   loops whose `if` has recur in both arms, with arms of one shape that read different variables
"""
import random
M=1<<64
def w(x): x&=M-1; return x-M if x>>63 else x
class Trap(Exception): pass
SP=[0,1,-1,2,3,-2,7,8,63,64,65,127,128,-128,-129,255,4095,4096,-4096,65535,65536,2147483647,2147483648,-2147483648,-2147483649,4294967295,4294967296,-4294967296,9223372036854775807,-9223372036854775808,9223372036854775806,281474976710655,-281474976710656,0x5555555555555555,w(0xAAAAAAAAAAAAAAAA),w(0xffff0000ffff1234),0x0000ffff0000abcd,1<<62,1<<48,(1<<40)+1,1099511628211]
BIN={"+":lambda a,b:w(a+b),"-":lambda a,b:w(a-b),"*":lambda a,b:w(a*b),"bit-and":lambda a,b:a&b,"bit-or":lambda a,b:a|b,"bit-xor":lambda a,b:a^b,
 "i64-shift-left":lambda a,b:w(a<<(b&63)),"u64-shift-right":lambda a,b:w((a&(M-1))>>(b&63)),"i64-shift-right":lambda a,b:a>>(b&63)}
CMP={"=":lambda a,b:a==b,"<":lambda a,b:a<b,">":lambda a,b:a>b,"<=":lambda a,b:a<=b,">=":lambda a,b:a>=b}
def quot(a,b):
    if b==0 or (a==-(1<<63) and b==-1): raise Trap()
    q=abs(a)//abs(b); return -q if (a<0)!=(b<0) else q
class G:
    def __init__(s,r,mode): s.r=r; s.n=0; s.fns=[]; s.trap=mode=="trap"; s.vec=mode=="vector"; s.dia=mode=="diamond"; s.loops=0
    def nm(s,p="v"): s.n+=1; return p+str(s.n)
    def lit(s):
        r=s.r; k=r.random(); return r.choice(SP) if k<.45 else r.randint(-20,70) if k<.8 else w(r.getrandbits(64)) if k<.9 else w((1<<r.randint(0,63))+r.choice([0,0,1,-1]))
    def I(s,d,env):   # -> (text, fn(envdict)->int)
        r=s.r; vs=[n for n,t in env if t=="I"]
        if d<=0 or r.random()<.12:
            if vs and r.random()<.7: n=r.choice(vs); return n,lambda e:e[n]
            k=s.lit(); return str(k),lambda e:k
        c=r.random()
        if s.vec and r.random()<.35: c=.9
        if c<.40:
            op=r.choice(list(BIN)); a=s.I(d-1,env); b=s.I(d-1,env) if r.random()<.55 else s.I(0,[]); f=BIN[op]
            if r.random()<.07 and a[0].isidentifier(): b=a
            return f"({op} {a[0]} {b[0]})",lambda e:f(a[1](e),b[1](e))
        if c<.44:
            a=s.I(d-1,env); b=s.I(d-1,env); k=s.lit()
            if s.trap and r.random()<.3: return f"(quot {a[0]} {b[0]})",lambda e:quot(a[1](e),b[1](e))
            if k in(0,-1): k=2
            return f"(quot {a[0]} {k})",lambda e:quot(a[1](e),k)
        if c<.47: a=s.I(d-1,env); return f"(bit-not {a[0]})",lambda e:~a[1](e)
        if c<.50:
            a=s.I(d-1,env); k=r.randint(0,31)
            def i32(x): x&=0xffffffff; return x-(1<<32) if x>>31 else x
            if r.random()<.5: return f"(i32-shift-left {a[0]} {k})",lambda e:i32(a[1](e)<<k)
            return f"(i32-shift-right {a[0]} {k})",lambda e:i32(a[1](e))>>k
        if c<.62:
            b=s.B(d-1,env); x=s.I(d-1 if r.random()<.5 else 0,env); y=s.I(d-1 if r.random()<.5 else 0,env)
            return f"(if {b[0]} {x[0]} {y[0]})",lambda e:x[1](e) if b[1](e) else y[1](e)
        if c<.76:
            bs=[];x=list(env)
            for _ in range(r.randint(1,3)):
                t=r.choice("IIIV"); q=(s.I if t=="I" else s.V)(d-1,x); n=s.nm(); bs.append((n,q)); x.append((n,t))
            z=s.I(d-1,x)
            def f(e):
                e=dict(e)
                for n,q in bs: e[n]=q[1](e)
                return z[1](e)
            return "(let ["+" ".join(f"{n} {q[0]}" for n,q in bs)+f"] {z[0]})",f
        if c<.84 and s.fns:
            n,ps,fn=r.choice(s.fns); a=[(s.I if t=="I" else s.V)(d-1 if r.random()<.4 else 0,env) for t in ps]
            return f"({n} {' '.join(q[0] for q in a)})",lambda e:fn(*[q[1](e) for q in a])
        if c<.93:
            v=s.V(d-1,env); 
            if r.random()<.2: return f"(vector-count {v[0]})",lambda e:len(v[1](e))
            i=s.I(d-1,env)
            if s.trap and r.random()<.3: 
                def f(e):
                    V=v[1](e); k=i[1](e)
                    if not 0<=k<len(V): raise Trap()
                    return V[k]
                return f"(vector-at {v[0]} {i[0]})",f
            return f"(vector-at {v[0]} (bit-and {i[0]} 3))",lambda e:v[1](e)[i[1](e)&3]
        return s.loop(d,env) if s.loops<2 else s.I(d-1,env)
    def loop(s,d,env):
        r=s.r; s.loops+=1; i=s.nm("i"); N=r.randint(1,9); cs=[(s.nm("c"),s.I(1,env)) for _ in range(r.randint(1,4))]; x=list(env)+[(i,"I")]+[(c,"I") for c,_ in cs]
        z=s.I(d-1,x); st=[]
        diam=r.random()<.4; B=s.B(1,x); 
        th=[(r.choice([c for c,_ in cs]) if r.random()<.6 else s.I(1,x)) for _ in cs]; el=[(r.choice([c for c,_ in cs]) if r.random()<.6 else s.I(1,x)) for _ in cs]
        nr=lambda q:(q,(lambda e,q=q:e[q])) if isinstance(q,str) else q
        th=[nr(q) for q in th]; el=[nr(q) for q in el]
        if not diam:
            th=[s.I(d-1 if r.random()<.5 else 1,x) for _ in cs]
        def f(e):
            e=dict(e); vals=[q[1](e) for _,q in cs]; e[i]=0
            for (c,_),v in zip(cs,vals): e[c]=v
            while e[i]<N:
                br=th if (not diam or B[1](e)) else el
                nv=[q[1](e) for q in br]
                for (c,_),v in zip(cs,nv): e[c]=v
                e[i]+=1
            return z[1](e)
        R=lambda q:f"(recur (+ {i} 1) {' '.join(t[0] for t in q)})"
        s.loops-=1
        return f"(loop [{i} 0 {' '.join(f'{c} {q[0]}' for c,q in cs)}] (if (>= {i} {N}) {z[0]} {f'(if {B[0]} {R(th)} {R(el)})' if diam else R(th)}))",f
    def B(s,d,env):
        r=s.r; c=r.random()
        if d<=0 or c<.7:
            op=r.choice(list(CMP)); a=s.I(d-1,env); b=s.I(d-1,env); f=CMP[op]
            return f"({op} {a[0]} {b[0]})",lambda e:f(a[1](e),b[1](e))
        a=s.B(d-1,env)
        if c<.8: return f"(not {a[0]})",lambda e:not a[1](e)
        b=s.B(d-1,env)
        return (f"(and {a[0]} {b[0]})",lambda e:a[1](e) and b[1](e)) if c<.9 else (f"(or {a[0]} {b[0]})",lambda e:a[1](e) or b[1](e))
    def V(s,d,env):   # vectors always have >=4 items
        r=s.r; vs=[n for n,t in env if t=="V"]
        if vs and (d<=0 or r.random()<.4): n=r.choice(vs); return n,lambda e:e[n]
        if d<=0 or r.random()<.35:
            q=[s.I(0,env) for _ in range(r.choice([4,5,6,7,8,9,12,17,33,64]) if r.random()<.5 else 4)]
            return "["+" ".join(a[0] for a in q)+"]",lambda e:[a[1](e) for a in q]
        v=s.V(d-1,env); k=r.randint(1,3); ch=[]; t=v[0]; alias=r.random()<.4; names=[]
        for _ in range(k):
            i=r.randint(0,3) if not(s.trap and r.random()<.1) else 70; q=s.I(0,env); ch.append((i,q))
        def f(e):
            V=v[1](e)
            for i,q in ch:
                V=list(V)
                if i>=len(V): raise Trap()
                V[i]=q[1](e)
            return V
        if r.random()<.5:
            for i,q in ch: t=f"(vector-assoc {t} {i} {q[0]})"
            return t,f
        bs=[];p=t
        for i,q in ch: n=s.nm("a"); bs.append(f"{n} (vector-assoc {p} {i} {q[0]})"); p=n; names.append(n)
        if not alias: return f"(let [{' '.join(bs)}] {p})",f
        # alias: also read an EARLIER version after the later update (in-place update of it would show)
        j=r.randrange(k); idx=r.randint(0,3); n=s.nm("z")
        def g(e):
            V=v[1](e); vers=[]
            for i,q in ch:
                V=list(V)
                if i>=len(V): raise Trap()
                V[i]=q[1](e); vers.append(V)
            V=list(V); V[0]=vers[j][idx]; return V
        return f"(let [{' '.join(bs)} {n} (vector-at {names[j]} {idx})] (vector-assoc {p} 0 {n}))",g
def _arms(s,env):
    """(let [outer..] (loop [i 0 c..] (if (>= i N) SUM (if TEST (recur ..) (recur ..))))): the arms differ only in the
    variables they read; SUM uses every variable in scope, so a value lost anywhere changes the result."""
    r=s.r; outer=[]; x=list(env)
    for _ in range(r.randint(0,2)): n=s.nm("q"); q=s.I(1,x); outer.append((n,q)); x.append((n,"I"))
    i=s.nm("i"); N=r.randint(1,6); cs=[]
    for _ in range(r.randint(1,5)): t=r.choice("IIIIV"); cs.append((s.nm("c"),t,s.V(0,x) if t=="V" else s.I(0,x)))
    sc=x+[(i,"I")]+[(c,t) for c,t,_ in cs]; iv=[n for n,t in sc if t=="I"]; vv=[n for n,t in sc if t=="V"]
    few=r.sample(iv,min(len(iv),r.choice([2,3,9])))
    def rd(pool): # one read: the same variable in both arms, or a different one in each
        a=r.choice(pool); return (a,a) if r.random()<.35 else (a,r.choice(pool))
    def arg(t):
        if t=="V": return rd(vv)
        k=r.random()
        if k<.5: return rd(few)
        if k<.6: q=str(s.lit()); return (q,q)
        o=r.choice(["+","-","*","bit-and","bit-or","bit-xor","i64-shift-left"]); a=rd(few)
        b=rd(few) if r.random()<.6 else (lambda q:(q,q))(str(r.randint(-3,70)))
        return tuple(f"({o} {a[j]} {b[j]})" for j in (0,1))
    A=[arg(t) for _,t,_ in cs]; inc=f"(+ {i} 1)"
    def val(q,e):
        if q[0]!="(": return e[q] if q in e else int(q)
        o,a,b=q[1:-1].split(" "); return BIN[o](val(a,e),val(b,e))
    def cmp():
        o=r.choice(list(CMP)); a=r.choice(iv); b=r.choice(iv) if r.random()<.6 else str(r.randint(-2,6))
        return f"({o} {a} {b})",lambda e:CMP[o](val(a,e),val(b,e))
    def test(d):
        k=r.random()
        if d==0 or k<.55: return cmp()
        a=test(d-1)
        if k<.7: return f"(not {a[0]})",lambda e:not a[1](e)
        b=test(d-1)
        return (f"(and {a[0]} {b[0]})",lambda e:a[1](e) and b[1](e)) if k<.87 else (f"(or {a[0]} {b[0]})",lambda e:a[1](e) or b[1](e))
    T=test(2); terms=[(n if t=="I" else f"(vector-at {n} 1)") for n,t in sc]; r.shuffle(terms); z=terms[0]
    for t in terms[1:]: z=f"(+ (* {z} 31) {t})"
    def total(e):
        g=lambda t:e[t] if t[0]!="(" else e[t.split()[1]][1]
        h=g(terms[0])
        for t in terms[1:]: h=w(w(h*31)+g(t))
        return h
    def f(e):
        e=dict(e)
        for n,q in outer: e[n]=q[1](e)
        v=[q[1](e) for _,_,q in cs]; e[i]=0; e.update(zip([c for c,_,_ in cs],v))
        while e[i]<N:
            j=0 if T[1](e) else 1; v=[val(a[j],e) for a in A]; e.update(zip([c for c,_,_ in cs],v)); e[i]+=1
        return total(e)
    R=lambda j:f"(recur {inc} {' '.join(a[j] for a in A)})"
    b=f"(loop [{i} 0 {' '.join(f'{c} {q[0]}' for c,_,q in cs)}] (if (>= {i} {N}) {z} (if {T[0]} {R(0)} {R(1)})))"
    return (f"(let [{' '.join(f'{n} {q[0]}' for n,q in outer)}] {b})" if outer else b),f
G.arms=_arms
def prog(seed,mode="general"):
    r=random.Random(f"{mode}:{seed}"); g=G(r,mode); trap=g.trap; out=["(ns t (:export [main]))"]; calls=[]
    for k in range(4 if trap else 12):
        np=r.randint(1,5); ps=[r.choice("IIIIV") for _ in range(np)]; ns=[g.nm("p") for _ in ps]; g.loops=0
        b=g.arms(list(zip(ns,ps))) if g.dia else g.I(r.randint(2,5),list(zip(ns,ps)))
        fn=(lambda b,ns:lambda *a:b[1](dict(zip(ns,a))))(b,ns); name=f"f{k}"
        out.append(f"(defn- {name} [{' '.join(n+(' :i64' if t=='I' else ' :vector-i64') for n,t in zip(ns,ps))}] :i64 {b[0]})"); g.fns.append((name,ps,fn))
        for _ in range(2 if trap else 4):
            a=[(g.lit() if t=="I" else [g.lit() for _ in range(r.randint(4,9))]) for t in ps]
            calls.append((name,fn,a))
    h=0;t="0"
    try:
        for _,fn,a in calls: h=w(h*31+fn(*a))
        exp=str(h)
    except Trap: exp="TRAP"
    binds=" ".join(f"h{i+1} (+ (* h{i} 31) ({n} {' '.join('['+' '.join(map(str,q))+']' if isinstance(q,list) else str(q) for q in a)}))" for i,(n,_,a) in enumerate(calls))
    out.append(f"(defn main [] :i64 (let [h0 0 {binds}] h{len(calls)}))"); return "\n".join(out)+"\n",exp
