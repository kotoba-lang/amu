# statements.py COMPILER FROM TO JOBS [KIND]: long random programs over vectors, holders and helpers. See README.md.
# Model: a vector is a Python list object. assoc! changes the object, conj / drop / assoc make a new one.
import random,os,sys,subprocess,tempfile,shutil,re,collections,time,hashlib,concurrent.futures as cf
M=(1<<61)-1
class Big(Exception): pass
class Stop(Exception): pass
TY={'V':':vector-i64','I':':i64','R':'[:ref :NS/R]','Q':'[:ref :NS/Q]','L':'[:list :vector-i64]','O':'[:option :vector-i64]','M':'[:map :i64 :vector-i64]'}
class G:
    def __init__(s,seed):
        s.r=random.Random(f'og{seed}'); s.k=0; s.fns=[]; s.n=0; s.depth=0; s.rich=s.r.random()<.6; s.odd=set(s.r.sample(['scope','clos','map','proto','try','atom','state','fnv','list','opt','rec','qrec','shadow','case'],s.r.randint(2,7))); s.instate=False
    def nm(s,p='v'): s.k+=1; return f'{p}{s.k}'
    def tick(s,n=1):
        s.n+=n
        if s.n>6000: raise Big
    def of(s,env,t): return [n for n,x in env if x==t]
    def I(s,env,d=1):
        r=s.r; vs=s.of(env,'V'); js=s.of(env,'I'); q=r.random()
        if vs and q<.55: n=r.choice(vs); i=r.randrange(3); return f'(vector-at {n} {i})',lambda e:e[n][i]
        if vs and q<.62: n=r.choice(vs); return f'(vector-count {n})',lambda e:len(e[n])
        if js and q<.8: n=r.choice(js); return n,lambda e:e[n]
        if d>0 and q<.9: a=s.I(env,d-1); b=s.I(env,d-1); return f'(bit-and (+ {a[0]} (* 3 {b[0]})) 1048575)',lambda e:(a[1](e)+3*b[1](e))&1048575
        if d>0 and q<.95 and vs: a=s.V(env,1); return f'(vector-at {a[0]} 1)',lambda e:a[1](e)[1]
        c=r.randint(0,99); return str(c),lambda e:c
    def B(s,env): a=s.I(env,0); c=s.r.randint(0,60); return f'(< {a[0]} {c})',lambda e:a[1](e)<c
    def src(s,env):   # a vector that already exists, by name or in a holder
        r=s.r; o=[]
        for n,t in env:
            if t=='V': o+=[(n,lambda e,n=n:e[n])]*2
            elif t=='R': o+=[(f'(:{f} {n})',lambda e,n=n,f=f:e[n][f]) for f in 'ab']
            elif t=='Q': o+=[(f'(:c {n})',lambda e,n=n:e[n]['c'])]+[(f'(:{f} (:r {n}))',lambda e,n=n,f=f:e[n]['r'][f]) for f in 'ab']
            elif t=='L': o+=[(f'(nth {n} {i})',lambda e,n=n,i=i:e[n][i]) for i in (0,1)]
            elif t=='M': o+=[(f'(get {n} {i} [7 8 9])',lambda e,n=n,i=i:e[n].get(i) if i in e[n] else [7,8,9]) for i in (1,2)]
            elif t=='O': o+=[(f'(option-or {n} [7 8 9])',lambda e,n=n:e[n][0] if e[n] else [7,8,9])]
            elif t=='A': o+=[(f'(deref {n})',lambda e,n=n:e[n][0])]
        return r.choice(o) if o else None
    def new(s,env):
        a=s.I(env,0); return (f'[{a[0]} 1 2]',lambda e:[a[1](e),1,2]) if s.r.random()<.6 else (f'(vector-conj (vector-conj (vector-conj (vector-i64) {a[0]}) 4) 5)',lambda e:[a[1](e),4,5])
    def V(s,env,d=2):
        r=s.r; q=r.random(); x=s.src(env)
        if d<=0 or q<.2: return x if x and r.random()<.9 else s.new(env)
        if q<.42: a=s.V(env,d-1); y=s.I(env); return f'(vector-conj {a[0]} {y[0]})',lambda e:(lambda u,z:u+[z])(a[1](e),y[1](e))
        if q<.58:
            a=s.V(env,d-1); i=r.randrange(3); y=s.I(env)
            def f(e): u=a[1](e); z=y[1](e); u[i]=z; return u
            return f'(vector-assoc! {a[0]} {i} {y[0]})',f
        if q<.68:
            c=s.B(env); a=s.V(env,d-1); b=s.V(env,d-1); f=lambda e:a[1](e) if c[1](e) else b[1](e)
            if 'case' in s.odd and r.random()<.4:
                j=s.I(env,0); z=s.V(env,d-1); return f'(case (bit-and {j[0]} 3) 0 {a[0]} 1 {b[0]} {z[0]})',lambda e:(lambda k:a if k==0 else b if k==1 else z)(j[1](e)&3)[1](e)
            return f'(if {c[0]} {a[0]} {b[0]})',f
        if q<.78:
            vs=s.of(env,'V'); n=r.choice(vs) if vs and 'shadow' in s.odd and r.random()<.5 else s.nm(); a=s.V(env,d-1); b=s.V([z for z in env if z[0]!=n]+[(n,'V')]*3,d-1); return f'(let [{n} {a[0]}] {b[0]})',lambda e:b[1]({**e,n:a[1](e)})
        if q<.80: a=s.V(env,d-1); return (f'(vector-drop (vector-conj {a[0]} 6) 1)',lambda e:a[1](e)[1:]+[6])
        if q<.82: a=s.V(env,d-1); y=s.I(env,0); return f'(vector-assoc {a[0]} 1 {y[0]})',lambda e:(lambda u,z:u[:1]+[z]+u[2:])(a[1](e),y[1](e))
        if q<.86 and 'fnv' in s.odd:
            n=s.nm('q'); a=s.V(env,d-1); cap=[z for z in env if z[1] in 'VI'] if 'clos' in s.odd else []; b=s.V(cap+[(n,'V')]*3,d-1); two=r.random()<.4
            def f(e): u=a[1](e); u=b[1]({**e,n:u}); return b[1]({**e,n:u}) if two else u
            return f'({"ap2" if two else "ap1"} (fn [{n}] {b[0]}) {a[0]})',f
        if q<.89 and 'proto' in s.odd and 'rec' in s.odd:
            a=s.H('R',env,d-1); y=s.I(env,0); return f'(grow {a[0]} {y[0]})',lambda e:s.grow(a[1](e),y[1](e))
        if q<.91 and 'try' in s.odd:
            a=s.V(env,d-1); b=s.V(env,d-1); y=s.I(env,0); u=s.nm('t')
            def f(e):
                v=a[1](e); k=y[1](e)
                if k&1: return b[1](e)
                v[0]=k; return v
            return f'(try (thr {a[0]} {y[0]}) (catch :i64 {u} {b[0]}))',f
        g=[f for f in s.fns if f[1]=='V']
        if g: return s.call(r.choice(g),env,d)
        return x or s.new(env)
    def grow(s,h,y): h['a'][0]=y; return h['a']+[y]
    def H(s,t,env,d):
        r=s.r; q=r.random(); l=s.of(env,t)
        if l and q<.4: n=r.choice(l); return n,lambda e:e[n]
        a=s.V(env,d-1)
        if t=='R':
            if l and q<.7:
                n=r.choice(l); f=r.choice('ab'); return f'(assoc {n} :{f} {a[0]})',lambda e:(lambda o:{**o,f:a[1](e)})(e[n])
            b=s.V(env,d-1); y=s.I(env,0); return f'(->R {a[0]} {b[0]} {y[0]})',lambda e:(lambda u,v:{'a':u,'b':v,'n':y[1](e)})(a[1](e),b[1](e))
        if t=='Q': h=s.H('R',env,d-1); return f'(->Q {h[0]} {a[0]})',lambda e:(lambda u:{'r':u,'c':a[1](e)})(h[1](e))
        if t=='L': b=s.V(env,d-1); return f'(typed-list-new [:list :vector-i64] {a[0]} {b[0]})',lambda e:(lambda u:(u,b[1](e)))(a[1](e))
        if t=='M': 
            b=s.V(env,d-1)
            if l and q<.7: n=r.choice(l); return f'(assoc {n} 1 {a[0]})',lambda e:(lambda o:{**o,1:a[1](e)})(e[n])
            return f'{{1 {a[0]} 2 {b[0]}}}',lambda e:(lambda u:{1:u,2:b[1](e)})(a[1](e))
        if t=='O': return f'(option-some-of [:option :vector-i64] {a[0]})',lambda e:(a[1](e),)
        if t=='A': return f'(atom {a[0]})',lambda e:[a[1](e)]
    def call(s,g,env,d):
        o=[]; same=None
        for t in g[2]:
            if t=='V':
                x=same if same and s.r.random()<.35 else s.V(env,d-1) if s.r.random()<.35 else (s.src(env) or s.new(env)); same=x
            elif t=='I': x=s.I(env,0)
            else: x=s.H(t,env,d-1)
            o.append(x)
        def f(e): return s.run(g,[x[1](e) for x in o])
        return f'({g[0]} {" ".join(x[0] for x in o)})',f
    def run(s,g,a):
        s.tick(); s.depth+=1
        if s.depth>60: raise Big
        try: return g[4](dict(zip(g[3],a)))
        finally: s.depth-=1
    def body(s,env,n,t):   # statements, then a value of type t
        r=s.r; out=[]; env=list(env)
        for _ in range(n):
            q=r.random(); kinds=[k for o,k in(('rec','R'),('qrec','Q'),('list','L'),('map','M'),('opt','O'),('atom','A')) if o in s.odd and (k!='Q' or 'rec' in s.odd)]
            if q<.32: 
                vs=s.of(env,'V'); m=s.nm(); x=s.V(env,2); out.append((m,x)); env=[z for z in env if z[0]!=m]+[(m,'V')]
            elif q<.52:   # change something, answer thrown away
                x=s.src(env) or s.new(env); i=r.randrange(3); y=s.I(env)
                def f(e,x=x,i=i,y=y): u=x[1](e); u[i]=y[1](e); return u
                out.append(('_',(f'(vector-assoc! {x[0]} {i} {y[0]})',f)))
            elif q<.64: m=s.nm('i'); x=s.I(env,2); out.append((m,x)); env.append((m,'I'))
            elif q<.76 and kinds: k=r.choice(kinds); m=s.nm(k.lower()); x=s.H(k,env,2); out.append((m,x)); env.append((m,k))
            elif q<.80 and s.of(env,'A'):
                m=r.choice(s.of(env,'A')); x=s.V(env,2)
                def f(e,m=m,x=x): e[m][0]=x[1](e); return e[m][0]
                out.append(('_',(f'(reset! {m} {x[0]})',f)))
            elif q<.84 and 'scope' in s.odd:
                en=[z for z in env if z[1]!='A']; x=s.body(en,r.randint(1,3),'I'); m=s.nm('i'); out.append((m,(f'(arena-scope {x[0]})',x[1]))); env.append((m,'I'))
            elif q<.94:   # a loop: two vectors that may change places
                i=s.nm('i'); a=s.nm(); b=s.nm(); A=s.V(env,1); Bv=s.V(env,1); k=r.randint(1,4); en=[z for z in env if z[1]!='A']+[(i,'I')]+[(a,'V'),(b,'V')]*3
                sts=s.body(en,r.randint(0,2),'P') if r.random()<.6 else None
                if sts: x,y,pre=sts[2],sts[3],sts
                else:
                    x=s.V(en,2); y=r.choice([(a,lambda e,a=a:e[a]),(b,lambda e,b=b:e[b]),s.V(en,2)]); pre=None
                def f(e,i=i,a=a,b=b,A=A,Bv=Bv,k=k,x=x,y=y,pre=pre):
                    u=A[1](e); w=Bv[1](e)
                    for j in range(k):
                        s.tick(3); e2={**e,i:j,a:u,b:w}
                        if pre: e2=pre[1](e2)
                        u2=x[1](e2); w=y[1](e2); u=u2
                    return u if ret else w
                ret=r.random()<.5; rec=f'(recur (+ {i} 1) {x[0]} {y[0]})'
                if pre: rec=f'(let [{pre[0]}] {rec})'
                m=s.nm(); g=(lambda f,ret:lambda e:f(e))(f,ret)
                f.__defaults__=f.__defaults__; 
                def F(e,i=i,a=a,b=b,A=A,Bv=Bv,k=k,x=x,y=y,pre=pre,ret=ret):
                    u=A[1](e); w=Bv[1](e)
                    for j in range(k):
                        s.tick(3); e2={**e,i:j,a:u,b:w}
                        if pre: e2=pre[1](e2)
                        u2=x[1](e2); w=y[1](e2); u=u2
                    return u if ret else w
                out.append((m,(f'(loop [{i} 0 {a} {A[0]} {b} {Bv[0]}] (if (= {i} {k}) {a if ret else b} {rec}))',F))); env.append((m,'V'))
            else:
                g=[f for f in s.fns if f[1]=='I']
                if g: m=s.nm('i'); x=s.call(r.choice(g),env,2); out.append((m,x)); env.append((m,'I'))
        def pre(e):
            e=dict(e)
            for m,x in out:
                s.tick(); z=x[1](e)
                if m!='_': e[m]=z
            return e
        T=' '.join(f'{m} {x[0]}' for m,x in out)
        if t=='P':
            x=s.V(env,1); y=s.V(env,1)
            return (T or '_ 0'),pre,x,y
        if t=='I':
            x=s.I(env,1); vs=s.of(env,'V'); vs=vs if len(vs)<6 else r.sample(vs,6)
            for v in vs: x=(f'(+ {x[0]} (* 7 (h {v})))',lambda e,x=x,v=v:x[1](e)+7*hh(e[v]))
            for n in [z for z in env if z[1] in 'RQLMOA'][:3]:
                z=s.src([n]); x=(f'(+ {x[0]} (h {z[0]}))',lambda e,x=x,z=z:x[1](e)+hh(z[1](e)))
            x=(f'(rem {x[0]} 1000003)',lambda e,x=x:x[1](e)%1000003)
        elif t=='V': x=s.V(env,2)
        else: x=s.H(t,env,2)
        return (f'(let [{T}] {x[0]})' if T else x[0]),lambda e:x[1](pre(e))
def hh(v):
    a=len(v)
    for x in v: a=(a*31+x)%1000003
    return a
H='(defn- h [v :vector-i64] :i64 (loop [i 0 a (vector-count v)] (if (= i (vector-count v)) a (recur (+ i 1) (rem (+ (* a 31) (vector-at v i)) 1000003)))))'
def gen(seed):
    s=G(seed); r=s.r; pre=[H,'(defrecord R [a :vector-i64 b :vector-i64 n :i64])','(defrecord Q [r [:ref :NS/R] c :vector-i64])','(defn- ap1 [f [:fn [[:vector-i64] :vector-i64]] v :vector-i64] :vector-i64 (f v))','(defn- ap2 [f [:fn [[:vector-i64] :vector-i64]] v :vector-i64] :vector-i64 (f (f v)))']
    if 'proto' in s.odd: pre+=['(defprotocol P (grow [this y]))','(extend-type R P (grow [this y] (let [_ (vector-assoc! (:a this) 0 y)] (vector-conj (:a this) y))))']
    if 'try' in s.odd: pre+=['(defn- thr [v :vector-i64 k :i64] :vector-i64 (if (= (bit-and k 1) 1) (throw 5) (vector-assoc! v 0 k)))']
    F=[]
    hold=[k for o,k in(('rec','R'),('qrec','Q'),('list','L'),('map','M'),('opt','O')) if o in s.odd and (k!='Q' or 'rec' in s.odd)]
    for _ in range(r.randint(1,5)):
        ts=[r.choice('VVVI') for _ in range(r.choice([1,1,2,2,3]))]
        if hold and r.random()<.35: ts.append(r.choice(hold))
        if r.random()<.08: ts=['I']*5+ts     # more than five parameters
        if 'V' not in ts: ts[0]='V'
        t=r.choice(['V','V','V','I']+(['R'] if 'rec' in s.odd else [])); ns=[s.nm('p') for _ in ts]; env=list(zip(ns,ts)); n=s.nm('f')
        if r.random()<.3:    # recursion: n goes down, the arguments go round
            c=s.nm('n'); en=env+[(c,'I')]; a=s.body(en,r.randint(0,2),t); vs=[x for x,y in env if y=='V']; args=[]
            P=s.body(en,r.randint(0,2),'P')
            for x,y in env: args.append(s.H(y,env,1) if y not in 'VI' else s.I(en,0) if y=='I' else r.choice([P[2],P[3]]) if r.random()<.6 else (lambda z:(z,lambda e:e[z]))(r.choice(vs)))
            # arguments that come from env only are fine inside the let of P
            g=[n,t,['I']+ts,[c]+ns,None]
            def f(e,a=a,P=P,args=args,c=c,g=g):
                if e[c]<=0: return a[1](e)
                e2=P[1](e); return s.run(g,[e[c]-1]+[x[1](e2) for x in args])
            g[4]=f; call=f'({n} (- {c} 1) {" ".join(x[0] for x in args)})'; tx=f'(if (<= {c} 0) {a[0]} (let [{P[0]}] {call}))'
            F.append(f'(defn- {n} [{c} :i64 {" ".join(x+" "+TY[y] for x,y in env)}] {TY[t]} {tx})')
            w=s.nm('f'); k=r.randint(1,3); s.fns.append((w,t,ts,ns,lambda e,g=g,k=k,ns=ns:s.run(g,[k]+[e[x] for x in ns])))
            F.append(f'(defn- {w} [{" ".join(x+" "+TY[y] for x,y in env)}] {TY[t]} ({n} {k} {" ".join(ns)}))'); continue
        b=s.body(env,r.randint(0,4),t); F.append(f'(defn- {n} [{" ".join(x+" "+TY[y] for x,y in env)}] {TY[t]} {b[0]})'); s.fns.append((n,t,ts,ns,b[1]))
    ms=[s.body([],r.randint(3,7),'I') for _ in range(r.randint(1,3))]
    for i,m in enumerate(ms): F.append(f'(defn- m{i} [] :i64 {m[0]})')
    main='(defn main [] :i64 '+'(+ '.join(f'(* {i*1000+1} (m{i})) ' for i in range(len(ms))).join(['(+ ',' 0'])+')'*(len(ms))+')'
    t=0
    for i,m in enumerate(ms): s.n=0; t+=(i*1000+1)*m[1]({})
    return pre,F,main,t
def text(p,ns='p'): pre,F,main,t=p; return '\n'.join([f'(ns {ns} (:export [main]))']+pre+F+[main]).replace(':NS/',f':{ns}/')+'\n'
def mods(p):   # half of the functions go to lib
    pre,F,main,t=p; n=len([f for f in F if re.match(r'\(defn- [f]\d+ ',f)]); L=F[:n]; names=[f.split()[1] for f in L]
    if any('R ' in x or ':NS/' in x for x in L) : lib_ns='lib'
    pr=lambda q:[x for x in q]
    lib='\n'.join([f'(ns lib (:export [{" ".join(names)}]))']+pre+[x.replace('(defn- f','(defn f',1) for x in L]).replace(':NS/',':lib/')+'\n'
    keep=[x for x in pre if not re.match(r'\((defrecord|defprotocol|extend-type)',x)]
    m='\n'.join(['(ns main (:require [lib :as l]) (:export [main]))']+keep+F[n:]+[main]).replace(':NS/',':lib/')
    m=re.sub(r'\((f\d+) ',r'(l/\1 ',m).replace('(->R ','(l/mkr ').replace('(->Q ','(l/mkq ').replace('(grow ','(l/gro ')+'\n'
    mk='(defn mkr [a :vector-i64 b :vector-i64 n :i64] [:ref :lib/R] (->R a b n))\n(defn mkq [r [:ref :lib/R] c :vector-i64] [:ref :lib/Q] (->Q r c))\n'; x=' mkr mkq'
    if any('defprotocol' in y for y in pre): mk+='(defn gro [r [:ref :lib/R] y :i64] :vector-i64 (grow r y))\n'; x+=' gro'
    sp='(defn- spelled [r [:ref :lib/R] w [:ref :lib/Q]] :i64 (+ (vector-count (:a r)) (vector-count (:b (:r w))) (vector-count (:c w)) (:n r)))\n'
    lib=lib.replace(']))',x+']))',1)+mk+sp; return lib,m+sp
SHA=lambda b:hashlib.sha256(b.encode()).hexdigest()
def one(q):
    C,D,n=q
    try: p=gen(n)
    except (Big,RecursionError): return n,'BIG',''
    if sum(map(len,p[1]))>16000: return n,'BIG',''
    want=p[3]; d=f'{D}/{n}'; os.mkdir(d); K=os.environ.get('KIND','static'); src=text(p)
    try:
        E={'KEXE_CAP_RESOURCES_35':d,'KEXE_STACK_BYTES':'8388608'}
        if K=='mod':
            os.mkdir(d+'/s'); lib,m=mods(p); lock=f'KSL1\nentry {d}/s/main.kotoba\nroot {d}/s\n'
            for k,t in(('lib',lib),('main',m)): open(f'{d}/s/{k}.kotoba','w').write(t); lock+=f'file {SHA(t)} {d}/s/{k}.kotoba\n'
            open(d+'/p.ksl','w').write(lock); src=lib+m
            c=subprocess.run([C,'compile',d+'/s/main.kotoba','--target','x86_64-linux','--output',d+'/o','--format','kx64-v1','--source-path',d+'/s','--source-lock',d+'/p.ksl','--source-lock-sha256',SHA(lock)],cwd=d,env=E,capture_output=True,timeout=60)
        elif K=='amumod':
            lib,m=mods(p); src=lib+m; h=D+'/home'+str(n%4); os.makedirs(h,exist_ok=True)
            for k,t in(('lib',lib),('main',m)): open(f'{d}/{k}.kotoba','w').write(t)
            c=subprocess.run([C,'compile','main.kotoba','--source-path','.','-o','o'],cwd=d,env={'HOME':h,'PATH':'/usr/bin:/bin'},capture_output=True,timeout=60)
        else:
            open(d+'/p.kotoba','w').write(src)
            a=[C,'compile','p.kotoba','--target','x86_64-linux','--output','o','--format','static'] if K=='static' else [C,'compile','p.kotoba','-o','o']+(['--target','wasm32-wasi'] if K=='wasm' else ['--no-cache'] if sys.platform=='darwin' else [])
            c=subprocess.run(a,cwd=d,env=E if K=='static' else {'HOME':D,'PATH':'/usr/bin:/bin'},capture_output=True,timeout=60)
        if c.returncode: return n,'REF',((c.stdout+c.stderr).decode(errors='replace')[:230],os.environ.get('SHOW') and print(src,(c.stdout+c.stderr)))[0]
        if K=='mod': open(d+'/b','wb').write(open(d+'/o','rb').read().split(b'\n\n',1)[1]); a=[D+'/runner',d+'/b','0','0','x86_64','-']
        elif K=='wasm': a=[(os.environ.get('WT') or shutil.which('wasmtime')),d+'/o']
        else: os.chmod(d+'/o',0o755); a=[d+'/o']
        x=subprocess.run(a,cwd=d,env={**E,'KEXE_ALLOW':'-','KEXE_STRUCTURED_REPORT':'1','KEXE_FUEL':'9000000000','HOME':D},capture_output=True,timeout=60); t=(x.stdout+x.stderr).decode(errors='replace')
        g=re.search(r':result (-?\d+)',t); g=int(g[1]) if g else int(x.stdout) if x.returncode==0 and re.fullmatch(rb'-?\d+\n',x.stdout) else None
        return n,'ok' if g==want else 'WRONG',f'want {want} got {g if g is not None else t[-160:]}'
    except subprocess.TimeoutExpired: return n,'TIMEOUT',''
    finally: shutil.rmtree(d)
if __name__=='__main__':
    import signal,atexit; signal.signal(signal.SIGTERM,lambda *a:sys.exit(1)); ME=os.getpid(); atexit.register(lambda:os.getpid()==ME and shutil.rmtree(D,ignore_errors=True))
    C=os.path.abspath(sys.argv[1]); os.environ['KIND']=sys.argv[5] if len(sys.argv)>5 else os.environ.get('KIND','static'); a,b,J=map(int,sys.argv[2:5]); D=os.path.realpath(tempfile.mkdtemp(prefix='og-')); R=collections.Counter(); W=collections.Counter()
    if os.environ.get('KIND')=='mod':
        shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../seed/x86_64-kx64-runner.kotoba'),D+'/runner.kotoba'); subprocess.run([C,'compile','runner.kotoba','--target','x86_64-linux','--output','runner','--format','kx64-runner'],cwd=D,env={'KEXE_CAP_RESOURCES_35':D,'KEXE_STACK_BYTES':'8388608'},check=True,capture_output=True); os.chmod(D+'/runner',0o755)
    T=time.time(); z=0
    with cf.ProcessPoolExecutor(J) as x:
        for n,k,m in x.map(one,[(C,D,i) for i in range(a,b)],chunksize=4):
            R[k]+=1
            if k=='REF': e=re.search(r'E\d+ .{0,60}',m); W[e[0] if e else m[:60]]+=1
            if k in('WRONG','TIMEOUT'): z+=1; z<12 and print(k,n,m,flush=True)
    shutil.rmtree(D); print(dict(R),W.most_common(6),int(time.time()-T),'s'); sys.exit(R['WRONG']+R['TIMEOUT']>0)
