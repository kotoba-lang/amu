"""Random programs over many types (integers at their limits, conversions, floats, strings, vectors, documents, records,
closures) with no expected result: systems.py runs each one on several systems and any difference is a finding.
prog(seed) gives the same program for the same seed."""
import random
LIM=[0,1,-1,2,3,7,10,63,64,65,-8,255,256,2147483647,2147483648,-2147483648,-2147483649,4294967295,4294967296,9223372036854775807,-9223372036854775808,-9223372036854775807,4611686018427387904]
FL=["0.0","-0.0","1.0","-1.5","0.1","1.0e300","-1.0e300","9223372036854775808.0","-9223372036854775808.0","9007199254740993.0","4.9e-324","3.75","-3.75"]
ST=["","a","ab","B","é","言葉","😀","0","-12","9223372036854775807","9223372036854775808","a b","x,y"," 7","z"]
KW=[":a",":b",":ab",":z",":n/k"]
EDN=["{:a 1 :b 2}","{:b 2 :a 1}","#{3 1 2}","#{1 2 3}","[1 2 3]","(1 2)","nil","true","\\\"s\\\"",":k","1.5","-7","[1 [2 {:a #{:x}}]]","sym","{}","[]"]
REC="[:record :t/r [[:x :i64] [:s :string]]]"
class P:
    def __init__(s,seed):
        s.r=random.Random(seed); s.n=0; s.have={k:[] for k in ("i","b","f","s","d","v","p","c")}; s.fns=[]
    def nm(s): s.n+=1; return f"x{s.n}"
    def e(s,t,d):
        r=s.r
        if s.have[t] and r.random()<(.55 if d else .75): return r.choice(s.have[t])
        return getattr(s,t)(max(d,0))
    def i(s,d):
        r=s.r; e=s.e
        if d<=0: return str(r.choice(LIM) if r.random()<.6 else r.randint(-99,99))
        a=lambda:e("i",d-1); k=lambda:str(r.choice([0,1,2,3,5,31,32,63]))
        return r.choice([
          lambda:f"({r.choice(['+','-','*','bit-and','bit-or','bit-xor','max','min'])} {a()} {a()})",
          lambda:f"({r.choice(['+','-','*'])} {a()} {a()})",
          lambda:f"({r.choice(['quot','rem','mod'])} {a()} {r.choice([a(),'3','-7','10','-1','2','100','64'])})",
          lambda:f"({r.choice(['inc','dec','bit-not','-','i32-wrap'])} {a()})",
          lambda:f"({r.choice(['i64-shift-left','i64-shift-right','u64-shift-right'])} {a()} {k()})",
          lambda:f"({r.choice(['i32-wrapping-add','i32-wrapping-mul','i32-xor'])} {a()} {a()})",
          lambda:f"(if {e('b',d-1)} {a()} {a()})",
          lambda:f"(f64-to-i64-truncating {r.choice([e('f',d-1),*FL[:5],'(i64-to-f64-rounded '+a()+')'])})",
          lambda:f"(string-length {e('s',d-1)})",
          lambda:f"(string-code-point-at (string-concat {e('s',d-1)} \"q\") {r.choice(['0']*6+['1',a()])})",
          lambda:f"(string-compare {e('s',d-1)} {e('s',d-1)})",
          lambda:f"(string-index-of {e('s',d-1)} {e('s',0)})",
          lambda:f"(vector-count {e('v',d-1)})",
          lambda:f"(vector-at (vector-conj {e('v',d-1)} 5) {r.choice(['0']*6+['1',a()])})",
          lambda:f"(document-count (document-vector {e('d',d-1)}))",
          lambda:f"(string-length (document-print {e('d',d-1)}))",
          lambda:f"(record-get {REC} {e('p',d-1)} :x)",
          lambda:f"({e('c',d-1)} {a()})",
          lambda:f"(ap {e('c',d-1)} {a()})",
          lambda:f"(let [y {a()}] (+ y {a()}))",
          lambda:f"(loop [k 0 a {a()}] (if (>= k {r.randint(1,9)}) a (recur (+ k 1) ({r.choice(['+','*','bit-xor'])} a (+ k {a()})))))",
        ])()
    def b(s,d):
        r=s.r; e=s.e
        if d<=0: return r.choice(["true","false"])
        return r.choice([
          lambda:f"({r.choice(['=','<','>','<=','>=','not='])} {e('i',d-1)} {e('i',d-1)})",
          lambda:f"({r.choice(['f64-eq','f64-lt','f64-le','f64-gt','f64-ge','f64-unordered'])} {e('f',d-1)} {e('f',d-1)})",
          lambda:f"({r.choice(['and','or'])} {e('b',d-1)} {e('b',d-1)})", lambda:f"(not {e('b',d-1)})",
          lambda:f"(string=? {e('s',d-1)} {e('s',d-1)})", lambda:f"(document-equal? {e('d',d-1)} {e('d',d-1)})",
          lambda:f"(string-contains? {e('s',d-1)} {e('s',0)})", lambda:f"(zero? {e('i',d-1)})"])()
    def f(s,d):
        r=s.r; e=s.e
        if d<=0: return r.choice(FL)
        return r.choice([lambda:f"({r.choice(['f64-add','f64-sub','f64-mul','f64-div'])} {e('f',d-1)} {e('f',d-1)})",
          lambda:f"({r.choice(['f64-neg','f64-abs','f64-sqrt'])} {e('f',d-1)})", lambda:f"({r.choice(['f64-min','f64-max'])} {e('f',d-1)} {e('f',d-1)})",
          lambda:f"(i64-to-f64-rounded {e('i',d-1)})", lambda:f"(f32-to-f64-exact (f64-to-f32-rounded {e('f',d-1)}))",
          lambda:f"(f64-from-bits {e('i',d-1)})"])()
    def s(s,d):
        r=s.r; e=s.e
        if d<=0: return '"'+r.choice(ST)+'"'
        return r.choice([lambda:f"(string-concat {e('s',d-1)} {e('s',d-1)})", lambda:f"(string-from-i64 {e('i',d-1)})",
          lambda:f"(string-upper {e('s',d-1)})", lambda:f"(string-replace-all {e('s',d-1)} \"a\" {e('s',0)})",
          lambda:f"(let [q {e('s',d-1)}] (string-substring q {r.choice(['0']*6+['1'])} (string-length q)))",
          lambda:f"(document-print {e('d',d-1)})", lambda:f"(record-get {REC} {e('p',d-1)} :s)", lambda:f"(if {e('b',d-1)} {e('s',d-1)} {e('s',d-1)})"])()
    def d(s,d):
        r=s.r; e=s.e
        if d<=0: return r.choice([lambda:f"(document-edn-read \"{r.choice(EDN)}\")",lambda:f"(document-i64 {r.choice(LIM)})",lambda:"(document-null)",lambda:f"(document-keyword {r.choice(KW)})",lambda:f"(document-string \"{r.choice(ST)}\")"])()
        k=lambda:f"(document-keyword {r.choice(KW)})"
        return r.choice([lambda:f"(document-vector {e('d',d-1)} {e('d',d-1)})", lambda:f"(document-map {k()} {e('d',d-1)})",
          lambda:f"(document-assoc (document-map (document-keyword :a) {e('d',d-1)}) {k()} {e('d',d-1)})",
          lambda:f"(document-merge (document-map {k()} {e('d',d-1)}) (document-map {k()} {e('d',d-1)}))",
          lambda:f"(document-set {e('d',d-1)})", lambda:f"(document-vector-conj (document-vector {e('d',d-1)}) {e('d',d-1)})",
          lambda:f"(document-i64 {e('i',d-1)})", lambda:f"(document-string {e('s',d-1)})", lambda:f"(document-bool {e('b',d-1)})",
          lambda:f"(document-edn-read (document-print {e('d',d-1)}))", lambda:f"(document-f64 {e('f',d-1)})"])()
    def v(s,d):
        r=s.r; e=s.e
        if d<=0: return "["+" ".join(str(r.choice(LIM)) for _ in range(r.randint(1,4)))+"]"
        return r.choice([lambda:f"(vector-conj {e('v',d-1)} {e('i',d-1)})", lambda:f"(vector-assoc (vector-conj {e('v',d-1)} 5) {r.choice(['0']*6+['1',e('i',0)])} {e('i',d-1)})",
          lambda:f"(vector-i64-from-bytes (string-to-utf8 {e('s',d-1)}))", lambda:f"[{e('i',d-1)} {e('i',d-1)}]", lambda:f"(vector-take {e('v',d-1)} 1)", lambda:f"(vector-drop {e('v',d-1)} 1)"])()
    def p(s,d): return f"(mk {s.e('i',d-1)} {s.e('s',d-1)})"
    def c(s,d):
        x=s.nm(); old=s.have; s.have={k:(old["i"]+[x] if k=="i" else []) for k in old}   # a closure keeps only integers here
        body=s.i(max(d-1,1)); s.have=old; return f"(fn [{x}] {body})"
T={"i":":i64","b":":bool","f":":f64","s":":string","d":":document","v":":vector-i64"}
def prog(seed):
    q=P(seed); r=q.r; out=["(ns t (:export [main]))",f"(defn- mk [x :i64 s :string] {REC} (record-new {REC} x s))","(defn- ap [f [:fn [[:i64] :i64]] x :i64] :i64 (f x))"]
    fs=[]
    for j in range(r.randint(1,3)):
        ps=[(q.nm(),r.choice("iibfsdv")) for _ in range(r.randint(1,3))]; q.have={k:[n for n,t in ps if t==k] for k in q.have}
        t=r.choice("iiibfsdv"); out.append(f"(defn- g{j} [{' '.join(n+' '+T[t_] for n,t_ in ps)}] {T[t]} {getattr(q,t)(3)})"); fs.append((f"g{j}",[t_ for _,t_ in ps],t))
    q.have={k:[] for k in q.have}; b=[]
    for _ in range(r.randint(3,7)):
        if fs and r.random()<.5: g,ps,t=r.choice(fs); x=f"({g} {' '.join(q.e(t_,1) for t_ in ps)})"
        else: t=r.choice("iiibfsdvpc"); x=getattr(q,t)(r.randint(1,3))
        n=q.nm(); b.append(f"{n} {x}"); q.have[t].append(n)
    h="7"
    for t in "ibfsdv":
        for n in q.have[t]:
            x={"i":n,"b":f"(if {n} 1 0)","f":f"(if (f64-unordered {n} {n}) 5 (f64-to-bits {n}))","s":f"(hs {n})","d":f"(hs (document-print {n}))","v":f"(vector-count {n})"}[t]; h=f"(+ (* 31 {h}) {x})"
    out.append("(defn- hs [s :string] :i64 (let [v (vector-i64-from-bytes (string-to-utf8 s))] (loop [k 0 h 7] (if (>= k (vector-count v)) h (recur (+ k 1) (+ (* h 31) (vector-at v k)))))))")
    out.append(f"(defn main [] :i64 (let [{chr(10).join('  '+x for x in b).strip()}]\n  {h}))"); return "\n".join(out)+"\n"
if __name__=="__main__":
    import sys; print(prog(int(sys.argv[1])),end="")
