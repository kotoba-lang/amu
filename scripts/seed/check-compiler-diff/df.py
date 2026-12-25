"""df.py MODE A B LIMIT-SECONDS ARGS: old and new compiler, the same bytes? MODE repo|t2|rich|edge"""
import sys,os,subprocess,hashlib,time,random,shutil,tempfile,collections,concurrent.futures as cf
B0=os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0,B0)
MODE,OLD,NEW,SECS=sys.argv[1],os.path.abspath(sys.argv[2]),os.path.abspath(sys.argv[3]),float(sys.argv[4]); X=sys.argv[5:]; W=int(os.environ.get("W","4")); RUN=os.environ.get("RUN"); t0=time.time()
LAST=[0]; C=collections.Counter(); T=collections.Counter()
A64=["aarch64-macos","aarch64-linux","arm64-ios","aarch64-aiueos-kernel-v1"]; ALL=A64+["x86_64-linux","wasm32-wasi"]
def one(full,args,cwd,out):
    if os.path.exists(out): os.unlink(out)
    t=time.time()
    d=os.open(cwd,os.O_RDONLY); o2=os.path.basename(out); out=cwd+"/"+o2
    if os.path.exists(out): os.unlink(out)
    ar=args+(["--format","static"] if "aarch64-linux" in args else [])
    i=ar.index("--target")+2; ar=ar[:i]+["--output",o2]+ar[i:]
    try: p=subprocess.run(["/bin/sh","-c",'exec "$@" 3<&%d'%d,"sh",full]+ar,cwd=cwd,capture_output=True,timeout=250,pass_fds=(d,)); rc=p.returncode
    except subprocess.TimeoutExpired: return "TIMEOUT",b"",b"",None
    finally: os.close(d)
    T[full]+=time.time()-t; h=None
    if os.path.exists(out): h=hashlib.sha256(open(out,"rb").read()).hexdigest(); LAST[0]=os.path.getsize(out); os.unlink(out)
    return rc,p.stdout,p.stderr,h
def cmp(name,args,cwd,tag,keep=None):
    out=tempfile.mktemp(dir=TMP,prefix="o"); a=one(OLD,args,cwd,out); 
    if a[3] and keep: shutil.copy(out,keep)
    b=one(NEW,args,cwd,out); os.path.exists(out) and os.unlink(out)
    C[(tag,"built" if a[3] else "refused rc %s"%a[0])]+=1
    if a!=b: C["DIFFERENT",tag]+=1; print("DIFFERENT",name,tag,a[0],b[0],a[3] and a[3][:10],b[3] and b[3][:10],a[2][-160:] if a[2]!=b[2] else "",b[2][-160:] if a[2]!=b[2] else "",flush=True); return False
    return True
TMP=tempfile.mkdtemp(prefix="rv1064b-")
def text(name,src,targets):
    f=tempfile.mktemp(dir=TMP,suffix=".kotoba"); open(f,"w").write(src); ok=True
    for t in targets: ok&=cmp(name,["compile",os.path.basename(f),"--target",t],TMP,t)
    if not ok: shutil.copy(f,B0+"/bad-"+str(name).replace("/","_")+".kotoba")
    os.unlink(f)
def left(): return time.time()-t0<SECS
if MODE=="repo":
    R=X[0]; k,m=int(X[1]),int(X[2]); fs=[]
    for q,d,f in os.walk(R):
        if ".git" in d: d.remove(".git")
        fs+=[q+"/"+x for x in f if x.endswith((".kotoba",".cljk"))]
    fs=[f for f in sorted(fs) if os.path.getsize(f)<400000][k::m]; jobs=[(f,t) for f in fs for t in (ALL if m>=1 else A64)]
    def go(f):
        if not left(): C["not reached"]+=1; return
        d=os.path.dirname(f); n=os.path.basename(f)
        for t in ALL: cmp(f[len(R):],["compile",n,"--target",t],d,t)
elif MODE=="edge":
    import edge2; k,m=int(X[0]),int(X[1]); fs=list(edge2.all_())[k::m]
    def go(z):
        if left(): text("edge-"+z[0],z[1],["aarch64-macos"] if z[0].startswith("press") else A64)
        else: C["not reached"]+=1
elif MODE=="mix":
    import mixf; fs=range(int(X[0]),int(X[0])+int(X[1]))
    def go(s):
        if left(): text("mix-%d"%s,mixf.prog(s),["aarch64-macos"] if s%8 else A64)
        else: C["not reached"]+=1
elif MODE in("t2","rich"):
    s0=int(X[0]); fs=range(s0,s0+int(X[1])); kind=X[2] if len(X)>2 else None
    if MODE=="t2":
        import t2f
        def go(s):
            if left(): text("t2-%s-%d"%(kind or "any",s),t2f.prog(s,kind),["aarch64-macos"] if s%8 else A64)
            else: C["not reached"]+=1
    else:
        a=sys.argv[:]; sys.argv=["rich","x",TMP,"0","0","1"]; g={"__name__":"rich"}; src=open(B0+"/rich.py").read(); i=src.index("def files(seed)"); i2=src.index("\ndef ",i+5); i3=src.index("def main_sub") ; e=src.find("\ndef ",i3); j=max(i2,e); exec(src[:j],g); sys.argv=a
        def go(s):
            if left(): text("rich-%d"%s,g["files"](s)["one.kotoba"],["aarch64-macos"] if s%5 else A64)
            else: C["not reached"]+=1
with cf.ThreadPoolExecutor(W) as p: list(p.map(go,fs))
shutil.rmtree(TMP); print(MODE,X,"%.0fs"%(time.time()-t0),"old %.1fs new %.1fs"%(T[OLD],T[NEW]))
for k in sorted(C,key=str): print("  ",k,C[k])
