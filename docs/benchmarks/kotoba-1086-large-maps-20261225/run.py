"""run.py AMU PACKAGER|- RUSTC|- [RUNS]: words and 1,000,000 keys; wall and user time (median), peak memory; every output is compared"""
import os,platform,resource,statistics,subprocess,sys,time,tempfile
H=os.path.dirname(os.path.abspath(__file__)); C,P,RC=[os.path.abspath(x) if x!="-" else None for x in sys.argv[1:4]]; R=int(sys.argv[4]) if len(sys.argv)>4 else 5
sys.path[:0]=[H,H+"/../../../fuzz/maps"]; mac=platform.system()=="Darwin"; D=os.path.realpath(tempfile.mkdtemp()); want=subprocess.run([sys.executable,H+"/words.py"],capture_output=True,text=True).stdout
f=os.open(D,os.O_RDONLY|os.O_DIRECTORY); f!=3 and os.dup2(f,3)
K={"ascending":"i","descending":"999999 - i","random":"X"}; S=lambda n:open(H+"/"+n).read()
def amu(n,s):
    open(f"{D}/{n}.kotoba","w").write(s)
    if mac:
        import macbuild; e=macbuild.build(C,P,D,n); assert not e,e; return f"{D}/{n}.macho"
    q=subprocess.run([C,"compile",n+".kotoba","--target","x86_64-linux","--output",n+".elf","--format","static"],cwd=D,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True); assert q.returncode==0,q; os.chmod(f"{D}/{n}.elf",0o755); return f"{D}/{n}.elf"
def run(x):
    a=time.time(); p=subprocess.Popen([x],cwd=D,pass_fds=[3],stdout=subprocess.PIPE,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D}); o=p.stdout.read().decode(); _,st,u=os.wait4(p.pid,0); return time.time()-a,u.ru_utime+u.ru_stime,u.ru_maxrss/(1048576 if mac else 1024),st,o
B=[("words","Kotoba",amu("words",S("words.kotoba")),want)]
for o,k in K.items():
    kk={"ascending":"i","descending":"(- 999999 i)","random":"(bit-and (* i 7046029254386353131) 4611686018427387903)"}[o]; ck={"ascending":"i","descending":"999999 - i","random":"(int64_t)(((uint64_t)i * 7046029254386353131ull) & 4611686018427387903ull)"}[o]; rk={"ascending":"i","descending":"999999 - i","random":"i.wrapping_mul(7046029254386353131) & 4611686018427387903"}[o]
    w="1000000 499999500000\n"; B.append((o,"Kotoba",amu("k"+o,S("keys.kotoba").replace("ns keys","ns k"+o).replace("KEY)",kk+")").replace("ORDER",o)),w))
    open(f"{D}/{o}.cpp","w").write(S("keys.cpp").replace("KEY",ck)); subprocess.run(["g++","-O2","-std=c++17","-o",f"{D}/{o}-cpp",f"{D}/{o}.cpp"],check=True); B.append((o,"C++ std::map",f"{D}/{o}-cpp",w))
    if RC or os.path.exists(f"{H}/{o}-rs"):
        x=f"{H}/{o}-rs"
        if RC: open(f"{D}/{o}.rs","w").write(S("keys.rs").replace("KEY",rk)); x=f"{D}/{o}-rs"; subprocess.run([RC,"-O","-o",x,f"{D}/{o}.rs"],check=True)
        B.append((o,"Rust BTreeMap",x,w))
T={}; print(platform.system(),platform.machine(),"load",os.getloadavg())
for r in range(R):
    for b in (B if r%2 else B[::-1]):
        t=run(b[2]); assert t[3]==0 and t[4]==b[3],(b,t); T.setdefault(b[:2],[]).append(t[:3]); print("raw",r,*b[:2],*["%.4f"%z for z in t[:3]],sep="\t")
for k,v in T.items(): print("%-11s %-14s wall %.3f s  cpu %.3f s  %.0f MB"%(*k,*[statistics.median(z[i] for z in v) for i in range(3)]))
print(want.strip()); print("load",os.getloadavg())
