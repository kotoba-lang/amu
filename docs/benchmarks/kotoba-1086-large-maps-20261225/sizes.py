import os,subprocess,sys,tempfile
C=[os.path.abspath(x) for x in sys.argv[1:3]]; D=tempfile.mkdtemp(); os.chdir(D)
T="[:map :i64 :i64]"; P={"no map":"(defn main [] :i64 42)",
"hello, one literal map, get":"(defn main [] :i64 (get {1 2 3 4} 3 0))",
"literal map, count":"(defn main [] :i64 (count {1 2 3 4}))",
"get + assoc":f"(defn main [] :i64 (get (assoc {{1 2 3 4}} 5 6) 3 0))",
"get + assoc, string keys":'(defn main [] :i64 (get (assoc {"a" 2 "b" 4} "c" 6) "b" 0))',
"count + keys":"(defn main [] :i64 (count (keys {1 2 3 4})))",
"assoc + dissoc":f"(defn main [] :i64 (count (dissoc (assoc {{1 2 3 4}} 5 6) 3)))",
"equal":f"(defn main [] :i64 (if (typed-map-equal {T} {{1 2}} {{1 2}}) 1 0))",
"everything":f"(defn- f [m {T}] :i64 (+ (count (keys m)) (count (vals m)) (get m 1 0) (if (typed-map-equal {T} m m) 1 0) (if (contains? m 1) 1 0)))\n(defn main [] :i64 (f (merge-with + (dissoc (assoc {{1 2 3 4}} 5 6) 3) {{1 2}})))"}
for t,x in(("x86_64-linux",["--format","static"]),("aarch64-macos",[]),("wasm32-wasi",[]),("wasm32-browser",[])):
    print(t)
    for n,s in P.items():
        r=[]
        for c in C:
            open("s.kotoba","w").write("(ns s (:export [main]))\n"+s+"\n")
            if os.path.exists("s.out"): os.unlink("s.out")
            q=subprocess.run([c,"compile","s.kotoba","--target",t,"--output","s.out"]+x,env={"PATH":"/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True,errors="replace"); r.append(os.path.getsize("s.out") if q.returncode==0 else (q.stdout+q.stderr)[:90])
        print(f"  {n:30}",*r,r[1]-r[0] if all(isinstance(z,int) for z in r) else "")
