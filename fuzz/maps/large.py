"""large.py --compiler C [--target T ..]: one map or set of up to N keys, changed OPS times, with two old versions read again at the end."""
import argparse,sys,os; sys.argv,A=[sys.argv[0]],sys.argv[1:]
import model
from model import KEYS,VALS,s64,lcg,dstr,M
def prog(kind,vk,U,ops,seed,mode):
    p=model.prog(kind,vk,U,1,10,0,mode); i=p.index("(defn- step"); isset=mode=="set"
    T=("[:set %s]"%KEYS[kind][0]) if isset else "[:map %s %s]"%(KEYS[kind][0],VALS[vk][0]); new="(typed-%s-new %s)"%("set" if isset else "map",T)
    order={"asc":"i","desc":"(- (- U 1) i)","rnd":"(hi x U)"}
    return p[:i]+f"""(defn main [] :i64
  (loop [i 0 x {seed} h 0 a {new} b {new} c {new}]
    (if (>= i {ops}) (+ h (walk a) (* 3 (walk b)) (* 5 (walk c)) (same a (rebuild a)) (* 2 (same a b)))
      (let [grow (< i {U}) k (if grow (cond (= {seed%3} 0) i (= {seed%3} 1) (- (- U 1) i) :else (hi x U)) (hi x U))
            r (if (and (not grow) (< (hi (nx x) 100) (if (< i {ops//2}) 90 30))) (del a k) (put a k i))]
        (recur (+ i 1) (nx x) (+ (* h 31) (count r) (if (= 0 (bit-and i 15)) (probe r (hi (nx (nx x)) U)) 0)) r (if (= i {ops//3}) r b) (if (= i {ops//2}) r c))))))"""
def ref(kind,vk,U,ops,seed,mode):
    isset=mode=="set"; kf=KEYS[kind][2]; vf,vd=VALS[vk][2],VALS[vk][4]; dk=dstr if KEYS[kind][0]==":string" else (lambda k:k); key=lambda k:kf(k,U); hi=lambda x,n:(x>>33)%n
    eq=isset or vk in("i64","str"); a={}; b=c={}; x=seed; h=0
    def walk(m):
        z=len(m); ks=sorted(m)
        for k in ks: z=s64(z*31+dk(k)+(0 if isset else vd(m[k])))
        if not isset: return s64(z+3*len(m))
        for k in ks: z=s64(z*31+dk(k))
        return z
    def probe(m,k):
        k=key(k); has=k in m
        if isset: return (1 if has else 0)+5*(3 if has else 5)
        return (1 if has else 0)+5*(vd(m[k] if has else vf(1,1))+(vd(m[k]) if has else 11))
    for i in range(ops):
        g=i<U; k=((i,U-1-i,hi(x,U))[seed%3] if g else hi(x,U))
        if not g and hi(lcg(x),100)<(90 if i<ops//2 else 30): a.pop(key(k),None)
        else: a[key(k)]=0 if isset else vf(k,i)
        h=s64(h*31+len(a)+(probe(a,hi(lcg(lcg(x)),U)) if i&15==0 else 0))
        if i==ops//3: b=dict(a)
        if i==ops//2: c=dict(a)
        x=lcg(x)
    e=lambda p,q:(1 if (p.keys()==q.keys() if isset else p==q) else 0) if eq else 2
    return s64(h+walk(a)+3*walk(b)+5*walk(c)+(1 if eq else 2)+2*e(a,b)),(len(a),len(b),len(c))
sizes=[(1000,20000),(1000,20000),(100000,300000)]
def pick(R,o):
    mode=R.choice(["map","map","set"]); kind=R.choice([k for k in KEYS if k in("asc","neg","ext","mix","str","pre")]); vk=R.choice(["i64","str"]) if mode=="map" else "i64"
    U,ops=R.choice(sizes)
    if U>1000 and (vk=="str" or kind in("str","pre")): U,ops=40000,120000   # string-from-i64 takes several vectors
    if o.target=="wasm": U,ops=min(U,20000),min(ops,60000)
    return mode,kind,vk,U,ops,R.randrange(1,2**40)
model.LARGE=(prog,ref,pick); sys.argv=[sys.argv[0]]+A; model.main()
