# functions.py COMPILER FROM TO JOBS [KIND]: 60 short random functions per program. See README.md.
import statements as og,random,os,sys,re,subprocess,tempfile,shutil,collections,time,concurrent.futures as cf
class S:
    def __init__(s,r): s.r=r; s.fns=[]; s.k=0
    def nm(s,p='v'): s.k+=1; return f'{p}{s.k}'
    def X(s,vs,rs):
        r=s.r
        if rs and r.random()<.3:
            n=r.choice(rs); f=r.choice('ab'); return f'(:{f} {n})',lambda e:e[n][f]
        n=r.choice(vs[-3:]) if r.random()<.75 else r.choice(vs); return n,lambda e:e[n]
    def num(s,vs,rs):
        r=s.r; c=r.randint(0,9)
        if r.random()<.6: return str(c),lambda e:c
        x=s.X(vs,rs); return f'(vector-at {x[0]} 0)',lambda e:x[1](e)[0]
    def val(s,vs,rs,d=1):
        r=s.r; q=r.random(); x=s.X(vs,rs); y=s.X(vs,rs); k=s.num(vs,rs); D=lambda:s.val(vs,rs,d-1) if d>0 and r.random()<.4 else x
        if q<.22: a=D(); return f'(vector-conj {a[0]} {k[0]})',lambda e:(lambda u,z:u+[z])(a[1](e),k[1](e))
        if q<.36:
            a=D(); i=r.randrange(2)
            if d>0 and r.random()<.3: b=s.val(vs,rs,0); k=(f'(vector-at {b[0]} 0)',lambda e:b[1](e)[0])
            def f(e): u=a[1](e); z=k[1](e); u[i]=z; return u
            return f'(vector-assoc! {a[0]} {i} {k[0]})',f
        if q<.41: return x
        if q<.50:
            c=r.randint(0,9); a=D(); g=s.num(vs,rs); return f'(if (< {g[0]} {c}) {a[0]} {y[0]})',lambda e:a[1](e) if g[1](e)<c else y[1](e)
        if q<.56:
            a=s.nm('a');b=s.nm('b');i=s.nm('i');n=r.randint(1,3);p=s.val([a,b],[],0);u=r.choice([(b,lambda e:e[b]),(a,lambda e:e[a]),s.val([a,b],[],0)]);t=r.random()<.5; o=(p,u) if t else (u,p); w=r.choice([a,b])
            def f(e):
                v={a:x[1](e)}; v[b]=y[1](e)
                for _ in range(n): z=o[0][1](v); v={a:z,b:o[1][1](v)} if 1 else 0
                return v[w]
            return f'(loop [{i} 0 {a} {x[0]} {b} {y[0]}] (if (= {i} {n}) {w} (recur (+ {i} 1) {o[0][0]} {o[1][0]})))',f
        if q<.62: n=s.nm('q'); b=s.val([n],[],d-1 if d>0 else 0); a=D(); return f'(ap (fn [{n}] {b[0]}) {a[0]})',lambda e:b[1]({n:a[1](e)})
        if q<.66: n=s.nm('l'); a=D(); b=s.val(vs+[n,n],rs,0); return f'(let [{n} {a[0]}] {b[0]})',lambda e:b[1]({**e,n:a[1](e)})
        if q<.69: return f'(vector-drop (vector-conj {x[0]} 6) 1)',lambda e:x[1](e)[1:]+[6]
        if s.fns:
            g=r.choice(s.fns); o=[D() if i==0 else y if r.random()<.6 else x for i in range(g[1])]; return f'({g[0]} {" ".join(z[0] for z in o)})',lambda e:g[2](*[z[1](e) for z in o])
        return x
    def body(s,vs,rs,n):
        r=s.r; out=[]; vs=list(vs); rs=list(rs)
        for _ in range(n):
            q=r.random()
            if q<.25:
                x=s.X(vs,rs); k=s.num(vs,rs); i=r.randrange(2)
                def f(e,x=x,k=k,i=i): u=x[1](e); u[i]=k[1](e); return u
                out.append(('_',f'(vector-assoc! {x[0]} {i} {k[0]})',f))
            elif q<.34:
                m=s.nm('r')
                if rs and r.random()<.6: o=r.choice(rs); f=r.choice('ab'); a=s.val(vs,rs,1); out.append((m,f'(assoc {o} :{f} {a[0]})',lambda e,o=o,f=f,a=a:(lambda h:{**h,f:a[1](e)})(e[o])))
                else: a=s.val(vs,rs,1); b=s.X(vs,rs); out.append((m,f'(->R {a[0]} {b[0]})',lambda e,a=a,b=b:(lambda u:{'a':u,'b':b[1](e)})(a[1](e))))
                rs.append(m)
            else: m=s.nm(); a=s.val(vs,rs); out.append((m,a[0],a[1])); vs.append(m)
        def run(e):
            e=dict(e)
            for m,_,f in out:
                z=f(e)
                if m!='_': e[m]=z
            return e
        return ' '.join(f'{m} {t}' for m,t,_ in out),run,vs,rs
    def fn(s,name,np,n):   # a helper: vectors in, a vector out
        ps=[s.nm('p') for _ in range(np)]; b=s.body(ps,[],n); x=s.val(b[2],b[3])
        tx=f'(let [{b[0]}] {x[0]})' if b[0] else x[0]; s.fns.append((name,np,lambda *a:x[1](b[1](dict(zip(ps,a))))))
        return f'(defn- {name} [{" ".join(p+" :vector-i64" for p in ps)}] :vector-i64 {tx})'
    def case(s,name):
        r=s.r; vs=['s0','s1'][:r.choice([1,1,2])]; pre=' '.join(f'{v} (vector-conj [{i+1} 2] 3)' for i,v in enumerate(vs)); n=r.randint(2,5); loop=r.random()<.3
        E=lambda:{v:[i+1,2,3] for i,v in enumerate(vs)}
        def rd(vs,rs):
            c=[(v,lambda e,v=v:e[v]) for v in vs]+[(f'(:{f} {q})',lambda e,q=q,f=f:e[q][f]) for q in rs for f in 'ab']; return r.sample(c,min(len(c),r.randint(1,4)))
        J=lambda L:(lambda t:t)( __import__('functools').reduce(lambda a,z:f'(+ (* 31 {a}) (h {z[0]}))',L,'0'))
        Jv=lambda L,e:__import__('functools').reduce(lambda a,z:31*a+og.hh(z[1](e)),L,0)
        if loop:
            a,b,i,t=s.nm('a'),s.nm('b'),s.nm('i'),s.nm('t'); B=s.body([a,b],[],n); L=rd(B[2],B[3]); x,y=r.choice(B[2]),r.choice(B[2]); k=r.randint(1,3); v1=vs[-1]
            def f():
                e=E(); m={a:e[vs[0]],b:e[v1]}; T=0
                for _ in range(k): z=B[1](m); T=(T*7+Jv(L,z))%1000003; m={a:z[x],b:z[y]}
                return T
            return f'(defn- {name} [] :i64 (let [{pre}] (loop [{i} 0 {a} {vs[0]} {b} {v1} {t} 0] (if (= {i} {k}) {t} (let [{B[0]}] (recur (+ {i} 1) {x} {y} (rem (+ (* {t} 7) {J(L)}) 1000003)))))))',f
        B=s.body(vs,[],n); L=rd(B[2],B[3]); return f'(defn- {name} [] :i64 (let [{pre} {B[0]}] (rem {J(L)} 1000003)))',lambda:Jv(L,B[1](E()))%1000003
def gen(seed,only=None):
    r=random.Random(f'dn{seed}'); s=S(r); pre=[og.H,'(defrecord R [a :vector-i64 b :vector-i64])','(defn- ap [f [:fn [[:vector-i64] :vector-i64]] v :vector-i64] :vector-i64 (f v))']
    F=[s.fn(f'f{i}',r.choice([1,1,2,2,3]),r.randint(0,3)) for i in range(6)]; C=[s.case(f'c{i}') for i in range(60)]
    return pre,F,C
def text(p,mod):
    pre,F,C=p; cs='\n'.join(c[0] for c in C)+'\n(defn main [] :i64 '+''.join('(rem (+ (* 31 ' for _ in C)+'0'+''.join(f') (c{i})) 1000000007)' for i in range(len(C)))+')\n'
    if not mod: return '(ns p (:export [main]))\n'+'\n'.join(pre+F)+'\n'+cs
    lib='(ns lib (:export ['+' '.join(f'f{i}' for i in range(len(F)))+' mkr]))\n'+'\n'.join(pre+[x.replace('(defn- f','(defn f',1) for x in F])+'\n(defn mkr [a :vector-i64 b :vector-i64] [:ref :lib/R] (->R a b))\n'
    m='(ns main (:require [lib :as l]) (:export [main]))\n'+'\n'.join([pre[0],pre[2]])+'\n'+re.sub(r'\((f\d) ',r'(l/\1 ',cs).replace('(->R ','(l/mkr ')+'(defn- spelled [r [:ref :lib/R]] :i64 (+ (vector-count (:a r)) (vector-count (:b r))))\n'
    return lib.replace('(defn mkr','(defn- spelled [r [:ref :lib/R]] :i64 (+ (vector-count (:a r)) (vector-count (:b r))))\n(defn mkr'),m
def build(C,D,d,K,p):
    E={'KEXE_CAP_RESOURCES_35':d,'KEXE_STACK_BYTES':'8388608'}; t=text(p,K in('mod','amumod'))
    if K in('mod','amumod'):
        lock=f'KSL1\nentry {d}/main.kotoba\nroot {d}\n'
        for k,x in(('lib',t[0]),('main',t[1])): open(f'{d}/{k}.kotoba','w').write(x); lock+=f'file {og.SHA(x)} {d}/{k}.kotoba\n'
        open(d+'/p.ksl','w').write(lock)
        a=[C,'compile',d+'/main.kotoba','--target','x86_64-linux','--output',d+'/o','--format','kx64-v1','--source-path',d,'--source-lock',d+'/p.ksl','--source-lock-sha256',og.SHA(lock)] if K=='mod' else [C,'compile','main.kotoba','--source-path','.','-o','o']
    else:
        open(d+'/p.kotoba','w').write(t); a=[C,'compile','p.kotoba','--target','x86_64-linux','--output','o','--format','static'] if K=='static' else [C,'compile','p.kotoba','-o','o']+(['--target','wasm32-wasi'] if K=='wasm' else [])
    os.path.exists(d+'/o') and os.unlink(d+'/o'); c=subprocess.run(a,cwd=d,env=E if K in('static','mod') else {'HOME':D,'PATH':'/usr/bin:/bin'},capture_output=True,timeout=100)
    if c.returncode: return 'REF '+(c.stdout+c.stderr).decode(errors='replace')[:200]
    if K=='mod': open(d+'/b','wb').write(open(d+'/o','rb').read().split(b'\n\n',1)[1]); a=[D+'/runner',d+'/b','0','0','x86_64','-']
    elif K=='wasm': a=[(os.environ.get('WT') or shutil.which('wasmtime')),d+'/o']
    else: os.chmod(d+'/o',0o755); a=[d+'/o']
    x=subprocess.run(a,cwd=d,env={**E,'KEXE_ALLOW':'-','KEXE_STRUCTURED_REPORT':'1','KEXE_FUEL':'9000000000','HOME':D},capture_output=True,timeout=60); u=(x.stdout+x.stderr).decode(errors='replace'); g=re.search(r':result (-?\d+)',u)
    return int(g[1]) if g else int(x.stdout) if x.returncode==0 and re.fullmatch(rb'-?\d+\n',x.stdout) else u[-160:]
def want(C):
    t=0
    for c in C: t=(t*31+c[1]())%1000000007
    return t
def one(q):
    C,D,n=q; K=os.environ.get('KIND','static'); d=f'{D}/{n}'; os.mkdir(d)
    try:
        p=gen(n); w=want(p[2]); g=build(C,D,d,K,p)
        if g==w: return n,'ok',''
        if isinstance(g,str) and g[:3]=='REF': return n,'REF',g
        for i,c in enumerate(p[2]):   # which function
            z=(p[0],p[1],[(c[0].replace(f'defn- c{i} ','defn- c0 '),c[1])]); w1=want(z[2]); g1=build(C,D,d,K,z)
            if g1!=w1: return n,'WRONG',f'case {i} want {w1} got {g1}\n    '+c[0]+'\n    '+'\n    '.join(p[1])
        return n,'WRONG',f'only together want {w} got {g}'
    except subprocess.TimeoutExpired: return n,'TIMEOUT',''
    finally: shutil.rmtree(d)
if __name__=='__main__':
    import signal,atexit; signal.signal(signal.SIGTERM,lambda *a:sys.exit(1)); ME=os.getpid(); atexit.register(lambda:os.getpid()==ME and shutil.rmtree(D,ignore_errors=True))
    C=os.path.abspath(sys.argv[1]); os.environ['KIND']=sys.argv[5] if len(sys.argv)>5 else os.environ.get('KIND','static'); a,b,J=map(int,sys.argv[2:5]); D=os.path.realpath(tempfile.mkdtemp(prefix='dn-')); R=collections.Counter(); T=time.time(); z=0
    if os.environ.get('KIND')=='mod':
        shutil.copy(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../seed/x86_64-kx64-runner.kotoba'),D+'/runner.kotoba'); subprocess.run([C,'compile','runner.kotoba','--target','x86_64-linux','--output','runner','--format','kx64-runner'],cwd=D,env={'KEXE_CAP_RESOURCES_35':D,'KEXE_STACK_BYTES':'8388608'},check=True,capture_output=True); os.chmod(D+'/runner',0o755)
    with cf.ProcessPoolExecutor(J) as x:
        for n,k,m in x.map(one,[(C,D,i) for i in range(a,b)]):
            R[k]+=1
            if k!='ok': z+=1; z<int(os.environ.get('MAXP','4')) and print(k,n,m[:int(os.environ.get('LEN','1500'))],flush=True)
    shutil.rmtree(D); print(dict(R),'programs of 60 functions',int(time.time()-T),'s'); sys.exit(R['WRONG']+R['TIMEOUT']>0)
