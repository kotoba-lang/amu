import subprocess,os,sys,tempfile
C=os.path.abspath(sys.argv[1]); P=sys.argv[2:] and os.path.abspath(sys.argv[2]); D=os.path.realpath(tempfile.mkdtemp())
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__))+"/../../../fuzz/maps")
if P:
    import macbuild; macbuild.fd3(D)
def run(k,b):
    n="l"; open(f"{D}/l.kotoba","w").write(f"(ns l (:export [main]))\n(defn main [] :i64 (loop [i 0 m (typed-map-new [:map :i64 :i64])] (if (= i {k}) (if (> (count m) 9) 0 1) (recur (+ i 1) {b}))))")
    for f in os.listdir(D):
        if f!="l.kotoba": os.unlink(D+"/"+f)
    if P: e=macbuild.build(C,P,D,n); x=f"{D}/{n}.macho"; assert not e,e
    else: subprocess.run([C,"compile","l.kotoba","--target","x86_64-linux","--output","l.elf","--format","static"],cwd=D,env={"KEXE_CAP_RESOURCES_35":D},check=True,capture_output=True); x=f"{D}/l.elf"; os.chmod(x,0o755)
    return subprocess.run([x],capture_output=True,text=True).returncode==0
for n,b in (("10 entries","(assoc m (rem i 10) i)"),("40 entries","(assoc m (rem i 40) i)"),("ascending","(assoc m i i)"),("descending","(assoc m (- 9000000 i) i)"),("random","(assoc m (* i 7046029254386353131) i)")):
    lo,hi=1000,4400000; assert run(lo,b)
    while hi-lo>40000:
        m=(lo+hi)//2
        if run(m,b): lo=m
        else: hi=m
    print(n,"works",lo,"stops",hi,flush=True)
