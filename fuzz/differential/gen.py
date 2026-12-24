"""Random Kotoba programs with an independent evaluator (amu#2002).

prog(seed, mode) returns (source, expected), where expected is the decimal result of main or "TRAP". The evaluator is
built next to the text and never looks at the compiler. The same seed and mode always give the same program.

Modes: general   arithmetic, shifts, comparisons, let, if, loop/recur, private calls, vectors
       vector    the same, with most expressions vector-assoc chains, including reads of an older version
       trap      quot by zero, quot overflow and out-of-range indexes may stop the program
       diamond   loops whose `if` has recur in both arms, with arms of one shape that read different variables
       shared    vectors made from each other with conj and vector-drop, changed with vector-assoc! (amu#2011)
"""
import random,re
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
class Vec(list):
    """One vector. Two names of one vector are the same Python object; every operation but vector-assoc! gives a new one."""
def _drop(v,k): return Vec(v[k:])
def _conj(v,x): return Vec(v+[x])
def _put(v,i,x): u=Vec(v); u[i]=x; return u
class S:
    """Vectors that share memory (amu#2011). vector-assoc! changes the vector itself: every name of that vector sees it, and
    no other vector does, also when one was made from the other. The text of a statement and its effect are made together;
    `run` interprets the statements on Python lists, so the expected answer never depends on how memory is shared."""
    def __init__(s,r): s.r=r; s.n=0; s.fns=[]
    def nm(s,p): s.n+=1; return p+str(s.n)
    # integers: a constant, a variable, an item, a count or a sum
    def I(s,env,d=1):
        r=s.r; iv=[n for n,t in env if t=="I"]; vv=[n for n,t in env if t=="V"]; k=r.random()
        if k<.3 or (not iv and not vv): c=r.randint(-9,99); return str(c),lambda e:c
        if k<.5 and iv: n=r.choice(iv); return n,lambda e:e[n]
        if k<.75 and vv: n=r.choice(vv); i=s.X(n); return f"(vector-at {n} {i[0]})",lambda e:e[n][i[1](e)]
        if k<.8 and vv: n=r.choice(vv); return f"(vector-count {n})",lambda e:len(e[n])
        if k<.84 and vv: n=r.choice(vv); return f"(reduce + 0 {n})",lambda e:w(sum(e[n]))
        if d<=0: c=r.randint(0,9); return str(c),lambda e:c
        a=s.I(env,d-1); b=s.I(env,d-1); o=r.choice("+-")
        if r.random()<.2 and vv: # the value makes a vector that shares with one in use
            n=r.choice(vv); m=s.nm("t"); return f"(let [{m} (conj {n} {a[0]})] (+ (vector-at {m} (- (vector-count {m}) 1)) {b[0]}))",lambda e:w(a[1](e)+b[1](e))
        return f"({o} {a[0]} {b[0]})",lambda e:BIN[o](a[1](e),b[1](e))
    def X(s,v): # an index of the vector called v
        r=s.r; k=r.randint(0,9)
        if r.random()<.25: return f"(- (vector-count {v}) 1)",lambda e:len(e[v])-1
        return f"(rem {k} (vector-count {v}))",lambda e:k%len(e[v])
    def T(s,env):
        a=s.I(env,0); b=s.I(env,0); o=s.r.choice(list(CMP)); return f"({o} {a[0]} {b[0]})",lambda e:CMP[o](a[1](e),b[1](e))
    # a vector made from (or the same as) the ones in env
    def V(s,env,d=1):
        r=s.r; vv=[n for n,t in env if t=="V"]; k=r.random()
        if not vv or k<.08:
            q=[r.randint(-9,99) for _ in range(r.randint(1,6))]; return "["+" ".join(map(str,q))+"]",lambda e:Vec(q)
        n=r.choice(vv)
        if k<.38: x=s.I(env,0); return f"(conj {n} {x[0]})",lambda e:_conj(e[n],x[1](e))
        if k<.52: i=s.X(n); return f"(vector-drop {n} {i[0]})",lambda e:_drop(e[n],i[1](e))
        if k<.62: i=s.X(n); x=s.I(env,0); return f"(vector-assoc {n} {i[0]} {x[0]})",lambda e:_put(e[n],i[1](e),x[1](e))
        if k<.70: return n,lambda e:e[n]
        if k<.80 and d>0:
            t=s.T(env); a=s.V(env,d-1); b=s.V(env,d-1); return f"(if {t[0]} {a[0]} {b[0]})",lambda e:(a if t[1](e) else b)[1](e)
        if k<.90 and s.fns:
            f=r.choice(s.fns);
            if f[1]=="V": return s.call(f,env)
        x=s.I(env,0); y=s.I(env,0); return f"(conj (conj {n} {x[0]}) {y[0]})",lambda e:_conj(_conj(e[n],x[1](e)),y[1](e))
    def call(s,f,env):
        name,_,ps,run=f; r=s.r; vv=[n for n,t in env if t=="V"]; a=[]
        for t in ps: a.append((lambda n:(n,lambda e:e[n]))(r.choice(vv)) if t=="V" else s.I(env,0))
        return f"({name} {' '.join(q[0] for q in a)})",lambda e:run(*[q[1](e) for q in a])
    # statements: [(name, type, text, effect)], a let binding each
    def stmts(s,env,n,d):
        r=s.r; out=[]; env=list(env)
        def add(n_,t,x,f): out.append((n_,x,f)); n_!="_" and env.append((n_,t))
        for _ in range(n):
            vv=[x for x,t in env if t=="V"]; k=r.random()
            if not vv or k<.34: q=s.V(env); add(s.nm("v"),"V",*q)
            elif k<.37:                          # the answer of an expression is changed directly
                q=s.V(env); x=s.I(env)
                def f(e,q=q,x=x): u=q[1](e); y=x[1](e); u[0]=y; return u
                add(s.nm("v"),"V",f"(vector-assoc! {q[0]} 0 {x[0]})",f)
            elif k<.62:
                v=r.choice(vv); i=s.X(v); x=s.I(env)
                def f(e,v=v,i=i,x=x): j=i[1](e); y=x[1](e); e[v][j]=y; return e[v]
                t=f"(vector-assoc! {v} {i[0]} {x[0]})"
                if r.random()<.75: add("_","V",t,f)
                else: add(s.nm("v"),"V",t,f)   # both names are the same vector from here on
            elif k<.68:                          # a vector in a record, a list or a map, changed through it
                v=r.choice(vv); u=r.choice(vv); b=s.nm("b"); how=r.randrange(3); i=r.randint(0,9); x=s.I(env,0)
                mk=[f"(->Rd {v} 7 {u})",f"(typed-list-new [:list :vector-i64] {v} {u})","{1 "+v+" 2 "+u+"}"][how]
                add(b,"B",mk,lambda e,v=v,u=u:(e[v],e[u])); g=lambda j:[f"({':a' if j==0 else ':b'} {b})",f"(nth {b} {j})",f"(get {b} {j+1} {v})"][how]
                if how: # typed containers read the item each time; the record's field is read as one more name
                    j=r.randrange(2); n_=s.nm("v"); add(n_,"V",g(j),lambda e,b=b,j=j:e[b][j]);
                else: j=r.randrange(2); n_=s.nm("v"); add(n_,"V",g(j),lambda e,b=b,j=j:e[b][j])
                def f(e,n_=n_,i=i,x=x): e[n_][i%len(e[n_])]=x[1](e); return e[n_]
                add("_","V",f"(vector-assoc! {n_} (rem {i} (vector-count {n_})) {x[0]})",f)
            elif k<.74 and s.fns: f=r.choice(s.fns); q=s.call(f,env); add(s.nm("v" if f[1]=="V" else "n"),f[1],*q)
            elif k<.86 and d>0: q=s.loop(env,d-1); add(s.nm("v" if q[2]=="V" else "n"),q[2],q[0],q[1])
            elif k<.91:                          # a function value that reads one vector while another is walked
                v=r.choice(vv); u=r.choice(vv); i=r.randint(0,9); a=s.nm("a"); y=s.nm("y"); q=s.nm("q")
                def f(e,v=v,u=u,i=i):
                    h=0
                    for z in e[v]: h=w(w(h*3)+z+e[u][i%len(e[u])])
                    return h
                add(s.nm("n"),"I",f"(walk (fn [{a} {y} {q}] (+ (* {a} 3) (+ {y} (vector-at {q} (rem {i} (vector-count {q})))))) {v} {u})",f)
            elif k<.94:                          # changed by a protocol method, by a function value, or through an option
                v=r.choice(vv); i=s.X(v); x=s.I(env,0); q=s.nm("q"); how=r.randrange(3)
                def f(e,v=v,i=i,x=x): j=i[1](e); y=x[1](e); e[v][j]=y; return len(e[v])
                add(s.nm("n"),"I",[f"(put-at (->Rp {v}) {i[0]} {x[0]})",
                    f"(let [{q}i {i[0]} {q}x {x[0]}] (ap (fn [{q}] (poke {q} {q}i {q}x)) {v}))",
                    f"(if-let [{q} (option-some-of [:option :vector-i64] {v})] (let [_ (vector-assoc! {q} {i[0]} {x[0]})] (vector-count {q})) 0)"][how],f)
            elif k<.97 and d>0:                  # an arena-scope: changes older vectors and gives a number back
                q=s.block(env,r.randint(1,4),0,"I"); add(s.nm("n"),"I",f"(arena-scope {q[0]})",q[1])
            else: q=s.I(env); add(s.nm("n"),"I",*q)
        return out,env
    def block(s,env,n,d,ty):
        st,x=s.stmts(env,n,d); q=s.V(x) if ty=="V" else s.sum(x)
        def f(e):
            e=dict(e)
            for n_,_,g in st: e[n_]=g(e)
            return q[1](e)
        return f"(let [{' '.join(f'{n_} {t}' for n_,t,_ in st)}] {q[0]})",f
    def sum(s,env): # one number that depends on every vector and number in scope
        t="0"; g=[]
        for n,ty in env:
            if ty=="I": t=f"(+ (* {t} 31) {n})"; g.append((n,0))
            if ty=="V": t=f"(reduce (fn [h x] (+ (* h 31) x)) (+ (* {t} 31) (vector-count {n})) {n})"; g.append((n,1))
        def f(e):
            h=0
            for n,v in g:
                if v:
                    h=w(h*31+len(e[n]))
                    for x in e[n]: h=w(h*31+x)
                else: h=w(h*31+e[n])
            return h
        return t,f
    def loop(s,env,d):
        r=s.r; i=s.nm("i"); N=r.randint(1,7); cs=[]
        for _ in range(r.randint(1,3)): cs.append((s.nm("v"),"V",s.V(env,0)))
        cs.append((s.nm("n"),"I",s.I(env,0))); x=env+[(i,"I")]+[(c,t) for c,t,_ in cs]
        def arm():
            st,y=s.stmts(x,r.randint(1,3),d); a=[]
            for c,t,_ in cs:
                if t=="V": n=r.choice([c]*3+[n for n,u in y if u=="V"]); a.append(s.V(y,0) if r.random()<.3 else (n,lambda e,n=n:e[n]))
                else: a.append(s.I(y))
            return st,a
        two=r.random()<.4; A=[arm() for _ in range(2 if two else 1)]; T=s.T(x)
        ty=r.choice("VI");
        if ty=="V": v=r.choice([c for c,t,_ in cs if t=="V"]); z=(v,lambda e:e[v])
        else: z=s.sum([(c,t) for c,t,_ in cs])
        def f(e):
            vals=[q[1](e) for _,_,q in cs]; e=dict(e); e[i]=0; e.update(zip([c for c,_,_ in cs],vals))
            while e[i]<N:
                st,a=A[0 if not two or T[1](e) else 1]; q=dict(e)
                for n_,_,g in st: q[n_]=g(q)
                vals=[g[1](q) for g in a]; e.update(zip([c for c,_,_ in cs],vals)); e[i]+=1
            return z[1](e)
        def R(k): st,a=A[k]; return f"(let [{' '.join(f'{n_} {t}' for n_,t,_ in st)}] (recur (+ {i} 1) {' '.join(g[0] for g in a)}))"
        b=f"(if {T[0]} {R(0)} {R(1)})" if two else R(0)
        return f"(loop [{i} 0 {' '.join(f'{c} {q[0]}' for c,_,q in cs)}] (if (>= {i} {N}) {z[0]} {b}))",f,ty
def shared(seed):
    r=random.Random(f"shared:{seed}"); s=S(r); out=["(ns t (:export [main]))","(defrecord Rd [a :vector-i64 k :i64 b :vector-i64])",
        "(defprotocol Pr (put-at [this i x]))","(defrecord Rp [v :vector-i64] Pr (put-at [this i x] (let [_ (vector-assoc! (:v this) i x)] (vector-count (:v this)))))",
        "(defn- poke [v :vector-i64 i :i64 x :i64] :i64 (let [_ (vector-assoc! v i x)] (vector-count v)))","(defn- ap [f [:fn [[:vector-i64] :i64]] v :vector-i64] :i64 (f v))",
        "(defn- walk [f [:fn [[:i64 :i64 :vector-i64] :i64]] v :vector-i64 u :vector-i64] :i64 (loop [i 0 h 0] (if (= i (vector-count v)) h (recur (+ i 1) (f h (vector-at v i) u)))))"]
    for k in range(r.randint(2,5)):
        ps=["V"]+[r.choice("VVI") for _ in range(r.randint(0,2))]; ns=[s.nm("p") for _ in ps]; ty=r.choice("VI"); env=list(zip(ns,ps))
        b=s.block(env,r.randint(1,5),1,ty)
        out.append(f"(defn- g{k} [{' '.join(n+(' :i64' if t=='I' else ' :vector-i64') for n,t in env)}] {':i64' if ty=='I' else ':vector-i64'} {b[0]})")
        s.fns.append((f"g{k}",ty,ps,(lambda b,ns:lambda *a:b[1](dict(zip(ns,a))))(b,ns)))
    b=s.block([],r.randint(5,12),2,"I"); out.append(f"(defn main [] :i64 {b[0]})"); return "\n".join(out)+"\n",str(b[1]({}))
class O:
    """Mode owner: expression trees over a few vectors, most of them with one user at a time, and random helper functions. A vector
    is an object with a name; vector-assoc! changes the object, conj makes a new one. Every vector has at least 3 items."""
    def __init__(s,r): s.r=r; s.n=0; s.fns=[]; s.loops=0
    def name(s,p): s.n+=1; return f"{p}{s.n}"
    def v(s,vs,xs,d):                                       # a tree whose value is a vector
        r=s.r; c=r.random()
        if d<=0 or c<.12: return ("var",r.choice(vs)) if vs else ("new",[r.randint(0,9) for _ in range(3)])
        if not vs and c<.5: return ("conj",("new",[r.randint(0,9) for _ in range(3)]),s.i(vs,xs,d-2))
        if c<.40: return ("conj",s.v(vs,xs,d-1),s.i(vs,xs,d-2))
        if c<.62: return ("set",s.v(vs,xs,d-1),r.randint(0,2),s.i(vs,xs,d-2))
        if c<.72: return ("if",s.b(vs,xs,d-2),s.v(vs,xs,d-1),s.v(vs,xs,d-1))
        if c<.82: w=s.name("v"); return ("let",w,s.v(vs,xs,d-1),s.v(vs+[w,w],xs,d-1))
        if c<.86: return ("do",s.i(vs,xs,d-1),s.v(vs,xs,d-1))
        if c<.90 and s.loops<2:
            s.loops+=1; w,i=s.name("v"),s.name("i"); t=("loop",w,i,r.randint(1,3),s.v(vs,xs,d-1),s.v(vs+[w,w,w],xs+[i],d-1)); s.loops-=1; return t
        return s.call("v",vs,xs,d) or ("var",r.choice(vs)) if vs else ("new",[1,2,3])
    def b(s,vs,xs,d): return ("lt",s.i(vs,xs,d),s.i(vs,xs,d))
    def i(s,vs,xs,d):                                       # a tree whose value is a number
        r=s.r; c=r.random()
        if (d<=0 or c<.05) and not (vs and r.random()<.6): return ("num",r.randint(0,9)) if not xs or r.random()<.5 else ("var",r.choice(xs))
        if d<=0: return ("at",("var",r.choice(vs)),r.randint(0,2))
        if c<.35: return ("at",s.v(vs,xs,d-1),r.randint(0,2))
        if c<.39: return ("count",s.v(vs,xs,d-1))
        if c<.58: return ("add",s.i(vs,xs,d-1),s.i(vs,xs,d-1))
        if c<.64: return ("if",s.b(vs,xs,d-2),s.i(vs,xs,d-1),s.i(vs,xs,d-1))
        if c<.80: w=s.name("v"); return ("let",w,s.v(vs,xs,d-1),("add",s.i(vs+[w,w],xs,d-1),s.i(vs+[w,w],xs,d-2)))
        if c<.83: w=s.name("x"); return ("let",w,s.i(vs,xs,d-1),s.i(vs,xs+[w],d-1))
        return s.call("i",vs,xs,d) or ("num",3)
    def call(s,k,vs,xs,d):
        f=[f for f in s.fns if f[1]==k]
        if not f: return None
        f=s.r.choice(f); return ("call",f)+tuple(s.v(vs,xs,d-1) if p[0]=="v" else s.i(vs,xs,d-2) for p in f[2])
    def text(s,t):
        k=t[0]; T=s.text
        if k=="var": return t[1]
        if k=="num": return str(t[1])
        if k=="new": return "(vector-i64 %d %d %d)"%tuple(t[1])
        if k=="conj": return f"(vector-conj {T(t[1])} {T(t[2])})"
        if k=="set": return f"(vector-assoc! {T(t[1])} {t[2]} {T(t[3])})"
        if k=="if": return f"(if {T(t[1])} {T(t[2])} {T(t[3])})"
        if k=="let": return f"(let [{t[1]} {T(t[2])}] {T(t[3])})"
        if k=="do": return f"(do {T(t[1])} {T(t[2])})"
        if k=="loop": return f"(loop [{t[1]} {T(t[4])} {t[2]} 0] (if (= {t[2]} {t[3]}) {t[1]} (recur {T(t[5])} (+ {t[2]} 1))))"
        if k=="lt": return f"(< {T(t[1])} {T(t[2])})"
        if k=="at": return f"(vector-at {T(t[1])} {t[2]})"
        if k=="count": return f"(vector-count {T(t[1])})"
        if k=="add": return f"(bit-and (+ (* 3 {T(t[1])}) {T(t[2])}) 1048575)"
        return "("+" ".join([t[1][0]]+[T(a) for a in t[2:]])+")"
    def run(s,t,e):
        k=t[0]; R=lambda u: s.run(u,e); s.steps+=1
        if s.steps>20000: raise OverflowError
        if k=="var": return e[t[1]]
        if k=="num": return t[1]
        if k=="new": return Vec(t[1])
        if k=="conj": a=R(t[1]); x=R(t[2]); return _conj(a,x)
        if k=="set": a=R(t[1]); a[t[2]]=R(t[3]); return a
        if k=="if": return R(t[2]) if R(t[1]) else R(t[3])
        if k=="let": return s.run(t[3],{**e,t[1]:R(t[2])})
        if k=="do": R(t[1]); return R(t[2])
        if k=="loop":
            v=R(t[4])
            for i in range(t[3]): v=s.run(t[5],{**e,t[1]:v,t[2]:i})
            return v
        if k=="lt": a=R(t[1]); return a<R(t[2])
        if k=="at": return R(t[1])[t[2]]
        if k=="count": return len(R(t[1]))
        if k=="add": a=R(t[1]); return (3*a+R(t[2]))&1048575
        a=[R(u) for u in t[2:]]; return s.run(t[1][3],dict(zip(t[1][2],a)))
class H(O):
    """Mode holder: like owner, and the vectors also live in records, in a record in a record, in lists, options and atoms, and go through
    function values. A name says its type: v vector, r record R, w record W, l list, o option, a atom, x or i number."""
    LT="[:list :vector-i64]"; OT="[:option :vector-i64]"
    def of(s,vs,k): return [n for n in vs if n[0]==k]
    def pick(s,k,vs,xs,d): return {"v":s.v,"i":s.i,"r":s.rec,"w":s.out}[k](vs,xs,d)
    def bind(s,vs,xs,d,k,body):                             # a new name for a holder, then a tree that can use it
        h=s.r.choice("rrrwwlloa"); n=s.name(h)
        t=s.lst(vs,xs,d-1) if h=="l" else s.opt(vs,xs,d-1) if h=="o" else ("atom",s.v(vs,xs,d-1)) if h=="a" else s.pick(h,vs,xs,d-1)
        return ("let",n,t,body(vs+[n]*3,xs,d-1))
    def lst(s,vs,xs,d):
        l=s.of(vs,"l"); c=s.r.random()
        if l and (d<=0 or c<.5): return ("var",s.r.choice(l))
        return ("list",)+tuple(s.v(vs,xs,d-1) for _ in range(2)) if c<.8 or d<=0 else ("lconj",s.lst(vs,xs,d-1),s.v(vs,xs,d-1))
    def opt(s,vs,xs,d): return ("some",s.v(vs,xs,d-1)) if s.r.random()<.8 else ("none",)
    def rec(s,vs,xs,d):
        r=s.r; c=r.random(); l=s.of(vs,"r"); w=s.of(vs,"w")
        if l and (d<=0 or c<.35): return ("var",r.choice(l))
        if d<=0 or c<.5: return ("R",s.v(vs,xs,d-1),s.v(vs,xs,d-1),s.i(vs,xs,d-2))
        if c<.62: return ("get","r",s.out(vs,xs,d-1))
        if c<.8: f=r.choice("abn"); q=s.rec(vs,xs,d-1); return ("put",f,q,s.i(vs,xs,d-2) if f=="n" else s.v(vs,xs,d-1))
        if c<.86 and l:                                     # (assoc r :a (conj (:a r) x))
            n=("var",r.choice(l)); f=r.choice("ab"); return ("put",f,n,("conj",("get",f,n),s.i(vs,xs,d-2)))
        if c<.92: return ("if",s.b(vs,xs,d-2),s.rec(vs,xs,d-1),s.rec(vs,xs,d-1))
        if c<.95 and s.loops<2:
            s.loops+=1; n,i=s.name("r"),s.name("i"); t=("loop",n,i,r.randint(1,3),s.rec(vs,xs,d-1),s.rec([m for m in vs if m[0]!="a"]+[n]*3,xs+[i],d-1)); s.loops-=1; return t
        return s.call("r",vs,xs,d) or ("R",s.v(vs,xs,d-1),s.v(vs,xs,d-1),("num",1))
    def out(s,vs,xs,d):
        r=s.r; c=r.random(); l=s.of(vs,"w")
        if l and (d<=0 or c<.5): return ("var",r.choice(l))
        if d<=0 or c<.7: return ("W",s.rec(vs,xs,d-1),s.v(vs,xs,d-1))
        return ("put","r",s.out(vs,xs,d-1),s.rec(vs,xs,d-1)) if c<.85 else ("put","v",s.out(vs,xs,d-1),s.v(vs,xs,d-1))
    def v(s,vs,xs,d):
        r=s.r; c=r.random(); p=s.of(vs,"v"); hs=[n for n in vs if n[0]!="v"]
        if hs and c<(.34 if d>0 else .6):
            n=r.choice(hs); h=n[0]; q=("var",n)
            if h=="r": return ("get",r.choice("ab"),q)
            if h=="w": return ("get","v",q) if r.random()<.4 else ("get",r.choice("ab"),("get","r",q))
            if h=="l": return ("nth",q,("num",r.randint(0,1)) if not xs or r.random()<.5 else ("low",("var",r.choice(xs))))
            if h=="o": return ("or",q,s.v(vs,xs,d-1))
            return ("deref",q)
        if d>0 and c<.46: return s.bind(vs,xs,d,"v",s.v)
        if d>0 and c<.52: return ("get",r.choice("ab"),s.rec(vs,xs,d-1))
        if d>0 and c<.56: return ("ap",r.choice(["ap1","ap2"]),*s.fn(xs,d-1),s.v(vs,xs,d-1))
        if d>0 and c<.59 and s.of(vs,"a"): return ("do",("reset",r.choice(s.of(vs,"a")),s.v(vs,xs,d-1)),s.v(vs,xs,d-1))
        return O.v(s,p,xs,d) if not hs else s.plain(vs,xs,d)
    def src(s,vs):                                          # a way to a vector that is in a name or in a holder; none when there is no
        r=s.r; n=r.choice(vs); q=("var",n)
        return {"v":q,"r":("get",r.choice("ab"),q),"w":r.choice([("get","v",q),("get",r.choice("ab"),("get","r",q))]),"l":("nth",q,("num",r.randint(0,1))),
                "o":("or",q,("new",[7,8,9])),"a":("deref",q)}[n[0]]
    def mix(s,vs,xs,d):                                     # append to a vector, change the new or the old one, read both and some more
        r=s.r; a=s.src(vs); n=s.name("v"); up=("conj",a,s.i(vs,xs,d-2)); h=[x for x in vs if x[0]=="r"]
        if h and r.random()<.4: n=s.name("r"); q=("var",r.choice(h)); f=r.choice("ab"); up=("put",f,q,("conj",("get",f,q),s.i(vs,xs,d-2)))
        elif r.random()<.25: n=s.name("r"); up=("R",up,s.src(vs),("num",1))
        elif r.random()<.2: up=s.call("v",vs,xs,1) or up
        new=vs+[n]*4; b=s.src(new); w=s.name("v"); read=lambda k:("at",s.src(new+[w]),r.randint(0,2)) if k==0 else ("add",read(k-1),("at",s.src(new+[w]),r.randint(0,2)))
        ch=("set",b,r.randint(0,2),s.i(vs,xs,d-2)); rest=("add",("at",s.src(new),0),("at",s.src(new),1))
        return ("let",n,up,("let",w,ch,read(3)) if r.random()<.6 else ("add",("at",ch,0),rest) if d<3 or r.random()<.5 else ("let",w,ch,s.i(new+[w],xs,d-1)))
    def fn(s,xs,d): n=s.name("v"); return n,s.v([n]*3,[],d)
    def plain(s,vs,xs,d):                                   # the rules of owner; a variable there must be a vector
        p=s.of(vs,"v"); c=s.r.random()
        if d<=0: return ("var",s.r.choice(p)) if p else ("new",[4,5,6])
        if c<.35: return ("conj",s.v(vs,xs,d-1),s.i(vs,xs,d-2))
        if c<.6: return ("set",s.v(vs,xs,d-1),s.r.randint(0,2),s.i(vs,xs,d-2))
        if c<.72: return ("if",s.b(vs,xs,d-2),s.v(vs,xs,d-1),s.v(vs,xs,d-1))
        if c<.86: w=s.name("v"); return ("let",w,s.v(vs,xs,d-1),s.v(vs+[w,w],xs,d-1))
        if c<.9 and s.loops<2:
            s.loops+=1; w,i=s.name("v"),s.name("i"); t=("loop",w,i,s.r.randint(1,3),s.v(vs,xs,d-1),s.v([m for m in vs if m[0]!="a"]+[w]*3,xs+[i],d-1)); s.loops-=1; return t
        return s.call("v",vs,xs,d) or ("new",[1,2,3])
    def i(s,vs,xs,d):
        r=s.r; c=r.random()
        if d<=0 or c<.25: return ("at",s.v(vs,xs,min(d-1,2)),r.randint(0,2)) if r.random()<.7 else ("num",r.randint(0,9)) if not xs else ("var",r.choice(xs))
        if c<.33: return ("get","n",s.rec(vs,xs,d-1))
        if c<.56 and vs: return s.mix(vs,xs,d)
        if c<.59: return ("count",s.v(vs,xs,d-1))
        if c<.66: return ("add",s.i(vs,xs,d-1),s.i(vs,xs,d-1))
        if c<.71: return ("if",s.b(vs,xs,d-2),s.i(vs,xs,d-1),s.i(vs,xs,d-1))
        if c<.86: return s.bind(vs,xs,d,"i",lambda a,b,e:("add",s.i(a,b,e),s.i(a,b,e-1)))
        if c<.9: w=s.name("v"); return ("let",w,s.v(vs,xs,d-1),("add",s.i(vs+[w,w],xs,d-1),s.i(vs+[w,w],xs,d-2)))
        return s.call("i",vs,xs,d) or ("num",3)
    def call(s,k,vs,xs,d):
        f=[f for f in s.fns if f[1]==k]
        if not f: return None
        f=s.r.choice(f); return ("call",f)+tuple(s.pick("i" if p[0]=="x" else p[0],vs,xs,d-2 if p[0]=="x" else d-1) for p in f[2])
    def text(s,t):
        k=t[0]; T=s.text
        if k=="R": return f"(->R {T(t[1])} {T(t[2])} {T(t[3])})"
        if k=="W": return f"(->W {T(t[1])} {T(t[2])})"
        if k=="get": return f"(:{t[1]} {T(t[2])})"
        if k=="put": return f"(assoc {T(t[2])} :{t[1]} {T(t[3])})"
        if k=="list": return f"(typed-list-new {s.LT} {T(t[1])} {T(t[2])})"
        if k=="lconj": return f"(typed-list-conj {s.LT} {T(t[1])} {T(t[2])})"
        if k=="nth": return f"(typed-list-nth {s.LT} {T(t[1])} {T(t[2])})"
        if k=="low": return f"(bit-and {T(t[1])} 1)"
        if k=="some": return f"(option-some-of {s.OT} {T(t[1])})"
        if k=="none": return f"(option-none-of {s.OT})"
        if k=="or": return f"(option-value-of {s.OT} {T(t[1])} {T(t[2])})"
        if k=="atom": return f"(atom {T(t[1])})"
        if k=="deref": return f"(deref {T(t[1])})"
        if k=="reset": return f"(reset! {t[1]} {T(t[2])})"
        if k=="ap": return f"({t[1]} (fn [{t[2]}] {T(t[3])}) {T(t[4])})"
        return O.text(s,t)
    def run(s,t,e):
        k=t[0]; R=lambda u: s.run(u,e)
        if k=="R": a=R(t[1]); b=R(t[2]); return {"a":a,"b":b,"n":R(t[3])}
        if k=="W": a=R(t[1]); return {"r":a,"v":R(t[2])}
        if k=="get": return R(t[2])[t[1]]
        if k=="put": q=R(t[2]); return {**q,t[1]:R(t[3])}
        if k=="list": a=R(t[1]); return (a,R(t[2]))
        if k=="lconj": a=R(t[1]); return a+(R(t[2]),)
        if k=="nth": a=R(t[1]); return a[R(t[2])]
        if k=="low": return R(t[1])&1
        if k=="some": return (R(t[1]),)
        if k=="none": return ()
        if k=="or": o=R(t[1]); d=R(t[2]); return o[0] if o else d
        if k=="atom": return Cell(R(t[1]))
        if k=="deref": return R(t[1]).x
        if k=="reset": e[t[1]].x=R(t[2]); return e[t[1]].x
        if k=="ap":
            v=R(t[4])
            for _ in range(int(t[1][2])): v=s.run(t[3],{t[2]:v})
            return v
        return O.run(s,t,e)
class Cell:
    def __init__(s,x): s.x=x
TYPES={"v":":vector-i64","x":":i64","i":":i64","r":"[:ref :t/R]","w":"[:ref :t/W]"}
def holder(seed):
    r=random.Random(f"holder:{seed}"); s=H(r); f1="[f [:fn [[:vector-i64] :vector-i64]] v :vector-i64] :vector-i64"
    out=["(ns t (:export [main]))","(defrecord R [a :vector-i64 b :vector-i64 n :i64])","(defrecord W [r [:ref :t/R] v :vector-i64])",f"(defn- ap1 {f1} (f v))",f"(defn- ap2 {f1} (f (f v)))"]
    for j in range(r.randint(1,5)):
        k=r.choice("vrri"); ps=[f"{h}{n}" for n,h in enumerate(r.choice(["r","r","v","w","rv","rr","vv","rx","vx","wr"]))]
        f=(f"g{j}",k,ps,s.pick(k,[p for p in ps if p[0]!="x"]*2,[p for p in ps if p[0]=="x"],r.randint(2,4)))
        out.append(f"(defn- {f[0]} ["+" ".join(f"{p} {TYPES[p[0]]}" for p in ps)+f"] {TYPES[k]} {s.text(f[3])})"); s.fns.append(f)
    return finish(s,r,out,r.randint(4,6))
def finish(s,r,out,d):
    ms=[(f"m{j}",s.i([],[],d)) for j in range(r.randint(2,5))]; w=0
    for n,t in ms: out.append(f"(defn- {n} [] :i64 {s.text(t)})")
    for n,t in ms: s.steps=0; w=(w*31+s.run(t,{}))%1000000007
    e="0"
    for n,_ in ms: e=f"(rem (+ (* 31 {e}) ({n})) 1000000007)"
    return "\n".join(out+[f"(defn main [] :i64 {e})"])+"\n",str(w)
def owner(seed):
    r=random.Random(f"owner:{seed}"); s=O(r); out=["(ns t (:export [main]))"]
    for j in range(r.randint(1,5)):
        k=r.choice("vvi"); ps=[f"v{chr(97+n)}" for n in range(r.choice([1,1,1,2]))]+(["xa"] if r.random()<.5 else [])
        f=(f"g{j}",k,ps,(s.v if k=="v" else s.i)([p for p in ps if p[0]=="v"],[p for p in ps if p[0]=="x"],r.randint(2,4)))
        out.append(f"(defn- {f[0]} ["+" ".join(f"{p} {':vector-i64' if p[0]=='v' else ':i64'}" for p in ps)+f"] {':vector-i64' if k=='v' else ':i64'} {s.text(f[3])})"); s.fns.append(f)
    return finish(s,r,out,r.randint(5,8))
class P(O):
    """Mode lines: short functions of a few plain statements. An old name is often read again after an append, a change or a call, and
    the answer of a vector-assoc! is often ignored. Made for calls between modules, where a vector is given or only lent."""
    def one(s,vs): return ("var",s.r.choice(vs[-2:] if s.r.random()<.5 else vs))
    def args(s,vs,f): return tuple(s.one(vs) if p[0]=="v" else ("num",s.r.randint(0,9)) for p in f[2])
    def some(s,vs,xs): return ("num",s.r.randint(0,99)) if not xs or s.r.random()<.7 else ("var",s.r.choice(xs))
    def digest(s,vs,xs):
        q=s.r.sample(vs,min(len(vs),s.r.randint(1,3))); t=("count",("var",q[0]))
        for n in q: t=("add",t,("add",("at",("var",n),0),("at",("var",n),s.r.randint(1,2))))
        for x in xs[-3:]: t=("add",t,("var",x))
        return t
    def lines(s,vs,xs,k,n):
        r=s.r; c=r.random(); vf=[f for f in s.fns if f[1]=="v"]; nf=[f for f in s.fns if f[1]=="i"]
        if n==0: return s.digest(vs,xs) if k=="i" else s.one(vs)
        w=s.name("v"); x=s.name("x")
        if not vs: return ("let",w,("new",[r.randint(0,9) for _ in range(3)]) if r.random()<.6 else ("conj",("new",[1,2,3]),("num",4)),s.lines([w],xs,k,n))
        if c<.27: t=("conj",s.one(vs),s.some(vs,xs))
        elif c<.42: t=("set",s.one(vs),r.randint(0,2),s.some(vs,xs)); return ("let",w,t,s.lines(vs+([w] if r.random()<.4 else []),xs,k,n-1))
        elif c<.65 and vf: f=r.choice(vf); t=("call",f)+s.args(vs,f)
        elif c<.88 and nf: f=r.choice(nf); return ("let",x,("call",f)+s.args(vs,f),s.lines(vs,xs+[x],k,n-1))
        elif c<.93: t=s.one(vs)
        elif s.loops==0:
            i=s.name("i"); s.loops=1; q=r.random(); a=("conj",("var",w),("var",i)); f=r.choice(vf) if vf else None
            b=a if q<.3 or not f else ("call",f)+tuple((("var",w) if z==0 or r.random()<.5 else s.one(vs)) if p[0]=="v" else ("var",i) for z,p in enumerate(f[2]))
            if q>.7: b=("set",b,r.randint(0,2),("var",i))
            if nf and r.random()<.5: g=r.choice(nf); y=s.name("x"); b=("let",y,("call",g)+s.args([w],g),("set",b,1,("var",y)))
            t=("loop",w,i,r.randint(1,4),s.one(vs),b); s.loops=0
        else: t=("conj",s.one(vs),("num",7))
        return ("let",w,t,s.lines(vs+[w],xs,k,n-1))
def lines(seed):
    r=random.Random(f"lines:{seed}"); s=P(r); out=["(ns t (:export [main]))"]
    for j in range(r.randint(2,6)):
        k=r.choice("vi"); ps=[f"v{chr(97+n)}" for n in range(r.choice([1,1,1,2]))]+(["xa"] if r.random()<.4 else [])
        f=(f"g{j}",k,ps,s.lines([p for p in ps if p[0]=="v"],[p for p in ps if p[0]=="x"],k,r.randint(1,4)))
        out.append(f"(defn- {f[0]} ["+" ".join(f"{p} {':vector-i64' if p[0]=='v' else ':i64'}" for p in ps)+f"] {':vector-i64' if k=='v' else ':i64'} {s.text(f[3])})"); s.fns.append(f)
    s.i=lambda vs,xs,d: s.lines([],[],"i",r.randint(3,7))
    return finish(s,r,out,0)
def split(src):
    """The same program as two modules: the functions of mode shared (g0, g1, ..) move to lib, main calls them there."""
    head,*rest=src.split("\n"); own=[l for l in rest if re.match(r"\(defn- g\d+ ",l)]; both=[l for l in rest if l and l not in own and not l.startswith("(defn main ")]
    main=[l for l in rest if l.startswith("(defn main ")]; names=" ".join(re.match(r"\(defn- (g\d+)",l)[1] for l in own)
    lib="\n".join([f"(ns lib (:export [{names}]))"]+both+[l.replace("(defn- g","(defn g",1) for l in own])+"\n"
    return "\n".join(["(ns main (:require [lib :as l]) (:export [main]))"]+both+[re.sub(r"\((g\d+) ",r"(l/\1 ",l) for l in main])+"\n",lib
def _divide(src):
    """A known program as two modules: every function but main moves to lib."""
    i=src.index("(defn main "); body=re.sub(r"^\(ns [^\n]*\n","",re.sub(r"^;;[^\n]*\n","",src[:i],flags=re.M),count=1,flags=re.M); names=re.findall(r"^\(defn-? (\S+)",body,re.M)
    lib=f"(ns lib (:export [{' '.join(names)}]))\n"+body.replace("(defn- ","(defn ").replace("[:ref :t/","[:ref :lib/")
    call=re.compile(r"\(("+"|".join(map(re.escape,sorted(names,key=len,reverse=True)))+r")(?=[ )])") if names else None
    m="(ns main (:require [lib :as l]) (:export [main]))\n"+(call.sub(r"(l/\1",src[i:]) if names else src[i:]); return [("lib",lib),("main",m)]
def modules(src,mode):
    """The same program as two or three modules, the last one main. Modes owner, holder and lines: every function g0, g1, .. goes to a, b or
    main, in this order, so it calls only its own module and earlier ones; the m functions stay in main. Other modules make the
    records of a with its functions mkr and mkw."""
    if mode=="shared": m,l=split(src); return [("lib",l),("main",m)]
    if mode=="case" and len(re.findall(r"(?m)^\(ns ",src))<2: return _divide(src)
    if mode=="case": return [(re.match(r"\(ns (\S+)",t)[1],t) for t in re.split(r"(?m)^(?=\(ns )",src)[1:]]   # a fixed program: one module after the other
    head,*L=[l for l in src.split("\n") if l]; r=random.Random(src); fn=lambda l:re.match(r"\(defn-? (\S+)",l); g=[l for l in L if fn(l) and re.match(r"g\d+$",fn(l)[1])]
    cut=sorted(r.choice([0,1,1,2]) for _ in g); cut[0]=0; home={fn(l)[1]:c for l,c in zip(g,cut)}; rec=any(l.startswith("(defrecord") for l in L); out=[]
    for k,name in enumerate(["a","b","main"]):
        body=[]; use=set()
        for l in L:
            f=fn(l)
            if f and f[1][:2]=="ap": body.append(l); continue
            if (home[f[1]] if f and f[1] in home else 2 if f else 0)!=k: continue
            def ref(m):
                h=home[m[1]]
                if h==k: return m[0]
                use.add(h); return f"({'ab'[h]}/{m[1]} "
            l=re.sub(r"\((g\d+) ",ref,l)
            if f and f[1] in home and k<2: l=l.replace("(defn- ","(defn ",1)
            if k: l=re.sub(r"\(->([RW]) ",lambda m:f"(a/mk{m[1].lower()} ",l)
            body.append(l.replace(":t/",":a/"))
        if name=="b" and 1 not in home.values(): continue
        if rec and k==0: body+=["(defn mkr [a :vector-i64 b :vector-i64 n :i64] [:ref :a/R] (->R a b n))","(defn mkw [r [:ref :a/R] v :vector-i64] [:ref :a/W] (->W r v))"]
        if rec: use|={0} if k else set(); body.append("(defn- spelled [r [:ref :a/R] w [:ref :a/W]] :i64 (+ (vector-count (:a r)) (vector-count (:b (:r w))) (vector-count (:v w)) (:n r)))")
        # a module must name the types it meets, and the one that makes a record all fields of it (E2128 on main, 2026-12-25)
        ex=["main"] if k==2 else [n for n,h in home.items() if h==k]+(["mkr","mkw"] if rec and k==0 else [])
        out.append((name,"\n".join([f"(ns {name} "+(f"(:require {' '.join(f'[{x} :as {x}]' for x in sorted('ab'[u] for u in use))}) " if use else "")+f"(:export [{' '.join(ex)}]))"]+body)+"\n"))
        if k==2 and "[b :as b]" not in out[-1][1]: out=[x for x in out if x[0]!="b"]   # a module nobody needs is refused
    return [x for x in out if x[0]!="a" or any("[a :as a]" in t for _,t in out)]
def prog(seed,mode="general"):
    if mode=="shared": return shared(seed)
    if mode in ("owner","holder","lines"):
        while True:
            try: return {"owner":owner,"holder":holder,"lines":lines}[mode](seed)
            except OverflowError: seed=f"{seed}x"   # too long: the next program of this seed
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
