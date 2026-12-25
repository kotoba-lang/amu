"""strings.py COMPILER [linux|arm|wasm|macos] [-|RUN|NODE|PACKAGER] [COUNT] [SEED]: string-compare against Python. Random pairs are
equal up to a random place, mostly around 8, 16 and 24 bytes, with characters of 1 to 4 bytes. Each pair is compared as written in
the source and as made by the program (string-concat, string-substring), twice: the first look at a string also checks its UTF-8."""
import atexit,os,random,shlex,shutil,subprocess,sys,tempfile
A=sys.argv+[None]*6; C=os.path.abspath(A[1]); T=A[2] or "linux"; X=A[3] or "-"; N=int(A[4] or 20); S=int(A[5] or 1)
H=os.path.dirname(os.path.abspath(__file__)); D=os.path.realpath(tempfile.mkdtemp()); atexit.register(shutil.rmtree,D,True)
if T=="macos": sys.path.insert(0,H); import macbuild; macbuild.fd3(D)
FLAGS={"linux":("x86_64-linux","--output","p.out","--format","static"),"arm":("aarch64-linux","--output","p.out","--format","static"),"wasm":("wasm32-wasi","--output","p.out")}
RUN={"arm":shlex.split(X),"wasm":[X,"--no-warnings",H+"/wasi.mts"]}.get(T,[])
text=lambda r,k:"".join(r.choice("abz~ 09"+"éßあ漢😀") if r.random()<.5 else r.choice("ab") for _ in range(k))
def prog(r):
    fs=[];want=""
    for f in range(5):
        lets=[];cmp=[];w=""
        for i in range(12):
            p=text(r,r.choice([0,0,1,3,6,7,8,9,15,16,17,24,33])); a,b=(p+text(r,r.choice([0,0,0,1,2,8,9])) for _ in "ab"); x,y=a.encode(),b.encode()
            if r.random()<.1: b,y=a,x
            lets.append(f'a{i} (string-substring (string-concat "é" (string-concat "{a}" "x")) 2 {2+len(x)}) b{i} (string-concat "{b}" "")')
            for u,v in ((f'"{a}"',f'"{b}"'),(f"a{i}",f"b{i}"),(f"a{i}",f'"{b}"'),(f"b{i}",f"b{i}")):
                cmp.append(f"(string-compare {u} {v})"); w+=str(2+(0 if u==v else (x>y)-(x<y)))
        steps=" ".join(f"s{j} (string-concat s{j-1} (string-from-i64 (+ 2 {c})))" for j,c in enumerate(cmp,1))
        fs.append(f'(defn- f{f} [s0 :string] :string (let [{" ".join(lets)} {steps}] s{len(cmp)}))'); want+=w
    once="".join(f"(f{f} " for f in reversed(range(5)))
    return "(ns p (:export [main]))\n"+"\n".join(fs)+f'\n(defn main [] :i64 (let [s {once}""{")"*5} t {once}s{")"*5} w (typed-cap-call :io/write :string :string (string-concat t "\\n"))] 0))\n',want*2
bad=0;seen=[0,0,0]
for i in range(S,S+N):
    s,want=prog(random.Random(i)); o=D+"/p.out"; e=None; open(D+"/p.kotoba","w").write(s)
    if os.path.exists(o): os.unlink(o)
    if T=="macos":
        e=macbuild.build(C,os.path.abspath(X),D,"p")
        if not e: os.rename(D+"/p.macho",o)
    else:
        q=subprocess.run([C,"compile","p.kotoba","--target",*FLAGS[T]],cwd=D,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True)
        if q.returncode: e=(q.stdout+q.stderr)[:300]
    if e: bad+=1; print("BAD",i,"compile",e); continue
    os.chmod(o,0o755); q=subprocess.run(RUN+[o],cwd=D,env={"PATH":"/bin"},pass_fds=[3] if T=="macos" else [],capture_output=True,text=True,errors="replace",timeout=60)
    for k in range(3): seen[k]+=want.count(str(k+1))
    if q.returncode or not q.stdout.startswith(want+"\n"): bad+=1; print("BAD",i,q.returncode,(q.stdout+q.stderr)[-200:]); open(f"strings-{i}.kotoba","w").write(s)
print(N,"programs,",sum(seen),"comparisons (smaller, equal, greater:",*seen,")",bad,"wrong"); sys.exit(bad>0)
