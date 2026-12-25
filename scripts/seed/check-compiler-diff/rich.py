"""Random typed programs (records, floats, strings, bytes, hashes, closures, exceptions, documents, constants), one file against 2-20 files."""
import sys,os,random,subprocess,concurrent.futures as cf,collections,time,shutil,hashlib,json
AMU,D,S,N,J=sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),int(sys.argv[5]); PROF=len(sys.argv)>6
T={"I":":i64","S":":string","F":":f64","B":":bool","Y":":bytes","V":":vector-i64","R":"[:ref :NS/value]","D":":document","C":"[:fn [[:i64] :i64]]","K":":keyword"}
FL=["0.1","1.5","-2.25","3.0","1e10","-0.0","0.333","123456.789"]; ST=["","a","é日本","x y","\\n","😀z","abc"*30,"Q"*130]; KW=[":a",":big/one",":c-d",":zed",":kw9"]
class G:
    def __init__(s,r): s.r=r; s.f=[]; s.n=0
    def v(s): s.n+=1; return f"v{s.n}"
    def call(s,t,d,e):
        c=[f for f in s.f if f[2]==t]
        if not c: return None
        f=s.r.choice(c); a=" ".join(s.x(p,d-1 if s.r.random()<.4 else 0,e) for p in f[1]); s.used.add(f[0]); q=f"(@{f[0]}@{' '+a if a else ''})"
        return f"(try {q} (catch e{s.n} (bit-xor e{s.n} 77)))" if f[3] else q
    def x(s,t,d,e):
        r=s.r; vs=[n for n,k in e if k==t]
        if vs and (d<=0 or r.random()<.25): return r.choice(vs)
        if d>0 and r.random()<.35:
            c=s.call(t,d,e)
            if c: return c
        if d>0 and r.random()<.12: return f"(if {s.x('B',d-1,e)} {s.x(t,d-1,e)} {s.x(t,d-1,e)})"
        if d>0 and r.random()<.12:
            k=r.choice("ISFYVR"); n=s.v(); a=s.x(k,d-1,e); return f"(let [{n} {a}] {s.x(t,d-1,e+[(n,k)])})"
        X=lambda k:s.x(k,d-1,e); q=r.random()
        if t=="I":
            if d<=0: return r.choice([str(r.randint(-9,99)),str(r.getrandbits(62)),"KN" if s.k else "5"])
            return r.choice([lambda:f"({r.choice(['+','-','*','bit-xor'])} {X('I')} {X('I')})",lambda:f"(string-byte-length {X('S')})",lambda:f"(f64-to-bits {X('F')})",lambda:f"(bytes-count {X('Y')})",
              lambda:f"(bytes-at ({r.choice(['bytes-sha256','bytes-blake3','bytes-sha256-scalar'])} {X('Y')}) {r.randint(0,31)})",lambda:f"(vector-at {X('V')} {r.randint(0,3)})",lambda:f"(:count {X('R')})",lambda:f"(string-length (document-edn-print {X('D')}))",
              lambda:f"(@ap@ (fn [y] ({r.choice('+-*')} y {X('I')})) {X('I')})",lambda:f"(let [g {X('C')}] (g {X('I')}))",lambda:f"(reduce + {X('I')} {X('V')})",lambda:f"(string-index-of {X('S')} \"a\")",lambda:f"(cond (= {X('K')} :a) {X('I')} :else {X('I')})",lambda:f"(f64-to-i64-truncating (f64-min 1e9 (f64-max -1e9 {X('F')})))"])()
        if t=="S":
            if d<=0: return '"'+r.choice(ST)+'"' if r.random()<.8 or not s.k else "KS"
            return r.choice([lambda:f"(string-concat {X('S')} {X('S')})",lambda:f"(string-from-i64 {X('I')})",lambda:f"(:label {X('R')})",lambda:f"(document-edn-print {X('D')})"])()
        if t=="F":
            if d<=0: return r.choice(FL) if r.random()<.8 or not s.k else "KF"
            return r.choice([lambda:f"(f64-{r.choice(['add','sub','mul','div'])} {X('F')} {X('F')})",lambda:f"(f64-sqrt (f64-abs {X('F')}))",lambda:f"(f64-neg {X('F')})"])()
        if t=="B": return r.choice([lambda:f"({r.choice(['<','=','>='])} {X('I')} {X('I')})",lambda:f"(string=? {X('S')} {X('S')})",lambda:f"(f64-lt {X('F')} {X('F')})"])() if d>0 else r.choice(["true","false"])
        if t=="Y": return f"(bytes-concat {X('Y')} {X('Y')})" if d>0 and r.random()<.4 else f"(string-to-utf8 {s.x('S',d-1,e)})"
        if t=="V": return f"(vector-assoc {X('V')} {r.randint(0,3)} {X('I')})" if d>0 and r.random()<.6 else "["+" ".join(s.x("I",0,e) for _ in range(r.randint(4,9)))+"]"
        if t=="R": s.used.add("mk"); return f"(@mk@ {s.x('S',d-1,e)} {s.x('I',d-1,e)})"
        if t=="K": return r.choice(KW)
        if t=="C": return f"(@adder@ {s.x('I',d-1,e)})"
        if t=="D": return r.choice([lambda:f"(@doc@ {s.x('S',d-1,e)} {r.choice(KW)})",lambda:f"(document-map {r.choice(KW)} (document-string {s.x('S',d-1,e)}) :own/{r.choice('pqr')} (document-keyword {r.choice(KW)}))"])()
def make(seed):
    r=random.Random(f"rich:{seed}"); g=G(r); g.k=True; g.used=set(); nf=r.randint(4,22); bodies=[]
    base={"mk":"(defn@ mk [l :string c :i64] [:ref :NS/value] (record [:ref :NS/value] l c))","ap":"(defn@ ap [f [:fn [[:i64] :i64]] n :i64] :i64 (f n))","adder":"(defn@ adder [k :i64] [:fn [[:i64] :i64]] (fn [x] (+ x k)))","doc":"(defn@ doc [s :string k :keyword] :document (document-map :shared/s (document-string s) :shared/k (document-keyword k)))"}
    for i in range(nf):
        ps=[r.choice("IIISFYVRDBK") for _ in range(r.randint(0,6))]; ns=[g.v() for _ in ps]; t=r.choice("IIIISSFYVRDC"); th=t=="I" and r.random()<.2
        b=g.x(t,r.randint(1,4),list(zip(ns,ps)))
        if th: b=f"(if (< {g.x('I',1,list(zip(ns,ps)))} {r.randint(-5,60)}) (throw {r.randint(1,99)}) {b})"
        bodies.append((f"f{i}",f"(defn@ f{i} [{' '.join(n+' '+T[k] for n,k in zip(ns,ps))}] {T[t]} {b})")); g.f.append((f"f{i}",ps,t,th))
    ml=[]; 
    for f in r.sample(g.f,min(len(g.f),9)):
        a=" ".join(g.x(p,1,[]) for p in f[1]); c=f"(@{f[0]}@{' '+a if a else ''})"; c=f"(try {c} (catch q (+ q 1000)))" if f[3] else c
        ml.append({"I":c,"S":f"(@out@ {c})","F":f"(f64-to-bits {c})","Y":f"(bytes-at (bytes-sha256 {c}) 3)","V":f"(reduce + 0 {c})","R":f"(let [z {c}] (+ (:count z) (@out@ (:label z))))","D":f"(@out@ (document-edn-print {c}))","C":f"(let [z {c}] (z 7))","K":"0"}[f[2]])
    e=ml[0]
    for m in ml[1:]: e=f"(+ (* 31 {e}) {m})"
    base["out"]='(defn@ out [s :string] :i64 (let [w (typed-cap-call :io/write :string :string s)] (string-byte-length s)))'
    return r,list(base.items())+bodies,f"(defn main [] :i64 {e})"
import re
RX=re.compile(r"@(\w+)@")
CONST='(def KN 12345)\n(def KS "constant é")\n(def KF 2.75)\n'
SCH="(:schemas {:NS/value [:record :NS/value [[:label :string] [:count :i64]]]})"
def files(seed):
    r,fs,main=make(seed); names=[n for n,_ in fs]
    single="(ns one (:export [main]) "+SCH.replace("NS","one")+")\n"+CONST+"\n".join(RX.sub(r"\1",b).replace("(defn@ ","(defn- ").replace("NS","one") for _,b in fs)+"\n"+main_sub(main,lambda n:n)+"\n"
    k=r.randint(1,min(19,len(fs))); deps={n:set(RX.findall(b)) for n,b in fs}; lvl={}
    if r.random()<.5: cuts=sorted(r.sample(range(1,len(fs)),k-1)); lvl={n:sum(i>=c for c in cuts) for i,n in enumerate(names)}
    else:
        for n in names: lo=max([lvl[d] for d in deps[n]] or [0]); lvl[n]=r.randint(lo,k-1) if r.random()<.6 else lo
    if lvl["mk"]!=min(lvl.values()): lvl["mk"]=min(lvl.values())
    ms=sorted(set(lvl.values())); mn={m:f"{r.choice(['lib','x-y','a.b_c','q'])}.m{m}" for m in ms}; home=mn[lvl["mk"]]; new={}
    for m in ms:
        for j,n in enumerate(n for n in names if lvl[n]==m): new[n]=f"h{j}"
    o={"one.kotoba":single}; exp=collections.defaultdict(set)
    def emit(m,items,ns,ex):
        use=set().union(*[RX.findall(b) for _,b in items]) if items else set(); by=collections.defaultdict(list)
        for n in use:
            if lvl[n]!=m: by[lvl[n]].append(n); exp[lvl[n]].add(new[n])
        if m!=lvl["mk"] and any("NS" in b for _,b in items) and "mk" not in by[lvl["mk"]]: by[lvl["mk"]].append("mk"); exp[lvl["mk"]].add(new["mk"])
        own={new[n] for n,_ in items if n in new}; al={}; req=[]; tk=set(own)
        for u,l in by.items():
            fs2=[new[n] for n in l]
            if r.random()<.3 and not set(fs2)&tk: tk|=set(fs2); al.update({n:new[n] for n in l}); req.append(f"[{mn[u]} :refer [{' '.join(sorted(fs2))}]]")
            else: al.update({n:f"a{u}/{new[n]}" for n in l}); req.append(f"[{mn[u]} :as a{u}]")
        r.shuffle(req); sub=lambda x:al.get(x[1],new.get(x[1]))
        ls=[]
        for n,b in items:
            b=RX.sub(sub,b).replace("NS",home[0:]) if "NS" in b else RX.sub(sub,b)
            if n: b=b.replace(f"(defn@ {n} ",f"({'defn' if new[n] in ex else 'defn-'} {new[n]} ",1)
            ls.append(b)
        return f"(ns {ns}"+(" (:require "+" ".join(req)+")" if req else "")+f" (:export [{' '.join(sorted(ex))}])"+(" "+SCH.replace("NS",home) if ns==home else "")+")\n"+CONST+"\n".join(ls)+"\n"
    ap=emit(None,[(None,main)],"app",["main"])
    for m in reversed(ms): p="src/"+mn[m].replace(".","/").replace("-","_")+".kotoba"; it=[(n,b) for n,b in fs if lvl[n]==m]; o[p]=emit(m,it,mn[m],set(exp[m]) or {"h0"})
    o["app.kotoba"]=ap; return o
def main_sub(b,f): return RX.sub(lambda x:f(x[1]),b)
def call(a,d,exe=AMU):
    try: r=subprocess.run(["nice","-n","19",exe]+a,cwd=d,env={"PATH":"/usr/bin:/bin","TMPDIR":d+"/tmp","HOME":d},capture_output=True,timeout=110); return r.returncode,r.stdout,r.stderr[-260:]
    except subprocess.TimeoutExpired: return "timeout",b"",b""
def one(s):
    d=f"{D}/r{s}"; os.makedirs(d+"/tmp"); f=files(s)
    for p,t in f.items(): os.makedirs(os.path.dirname(f"{d}/{p}"),exist_ok=True); open(f"{d}/{p}","w").write(t)
    a=call(["run","one.kotoba"],d); b=call(["run","app.kotoba","--source-path","src"],d); left=os.listdir(d+"/tmp")
    k="ok" if a[:2]==b[:2] and a[0]==0 else "both-refused" if a[0]==1 and b[0]==1 else "both-stop" if a[:2]==b[:2] else "DIFF"
    if left: k="LEFT"
    if k not in("ok",): shutil.copytree(d,D+"/keep/"+str(s),dirs_exist_ok=True)
    shutil.rmtree(d); return k,s,len(f)-1,a,b
os.makedirs(D+"/keep",exist_ok=True); C=collections.Counter(); F=collections.Counter(); sh=collections.Counter(); t=time.time(); H=hashlib.sha256(); out={}
with cf.ThreadPoolExecutor(J) as ex:
    for k,s,n,a,b in ex.map(one,range(S,S+N)):
        C[k]+=1; F[n]+=1; sh[k]+=1; out[s]=[a[0],hashlib.sha256(a[1]).hexdigest()[:10],b[0],hashlib.sha256(b[1]).hexdigest()[:10]]
        if k!="ok" and sh[k]<=4: print(k,s,n,a[0],a[1][-60:],a[2][-200:],"##",b[0],b[1][-60:],b[2][-260:],flush=True)
json.dump(out,open(D+"/out.json","w")); print(dict(C),"files",dict(sorted(F.items())),round(time.time()-t),"s")
