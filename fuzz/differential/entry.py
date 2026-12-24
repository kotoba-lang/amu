"""Every route that makes a program must treat `main` alike (KOTOBA-1080, amu#1894): the same answer and the same sentence for a
single file and for a locked project, on every target of the Linux compiler and through its public command line.

  entry.py --compiler AMU [--host PUBLIC_AMU]      (--host: the --format host-entry image, `amu check|compile|run FILE`)
"""
import argparse,concurrent.futures as cf,hashlib,os,re,subprocess,sys,tempfile
A=argparse.ArgumentParser(); A.add_argument("--compiler",required=True); A.add_argument("--host")
X="(ns a (:export [main]))\n"; Y="(ns a (:export [f]))\n(defn f [] :i64 1)\n"; T="'main' must return :i64 (found "
# name: source, what a program route says, what check says ("" = good)
C={"none":(Y,"no 'main' function found (add (defn main [] :i64 42))",""),
 "param":(X+"(defn main [x :i64] :i64 x)","'main' must take 0 arguments (found 1)",None),
 "string":(X+'(defn main [] :string "x")',T+":string)",None), "inferred":(X+'(defn main [] "x")',T+":string)",None),
 "bool":(X+"(defn main [] :bool true)",T+":bool)",None), "vector":(X+"(defn main [] :vector-i64 [1])",T+":vector-i64)",None),
 "unexported":(Y+"(defn main [] :i64 1)","'main' is not exported (add (:export [main]) to ns)",""),
 "private":(Y+"(defn- main [] :i64 1)","'main' must be defined with defn",""), "constant":(Y+"(def main 3)","'main' must be defined with defn",""),
 "good":(X+"(defn main [] :i64 42)","",""), "two":("(ns a (:export [main f]))\n(defn f [s :string] :string s)\n(defn main [] :i64 42)","",""),
 "no-export-clause":("(ns a)\n(defn f [x :i64] :i64 x)\n(defn main [] :i64 (f 42))","","")}
def main():
    o=A.parse_args(); bad=[]; n=0; h=lambda s:hashlib.sha256(s.encode()).hexdigest()
    with tempfile.TemporaryDirectory(prefix="amu-entry-") as D, cf.ThreadPoolExecutor(4) as ex:
        D=os.path.realpath(D)
        def run(c,*a):
            env={"TMPDIR":D} if c==o.host else {"KEXE_CAP_RESOURCES_35":D}
            r=subprocess.run([os.path.abspath(c),*a],cwd=D,env=env,capture_output=True,text=True,errors="replace",timeout=120); return r.returncode,r.stdout+r.stderr
        def one(k):
            src,prog,chk=C[k]; chk=prog if chk is None else chk; d=f"{D}/{k}"; os.makedirs(d+"/obj"); f=f"{d}/one.kotoba"; open(f,"w").write(src+"\n")
            a,b=d+"/a.kotoba",d+"/h.kotoba"; sa=src.replace("(ns a","(ns a (:require [h :as h])",1)+"\n(defn- z [] :i64 (h/g))\n"; sb="(ns h (:export [g]))\n(defn g [] :i64 5)\n"
            open(a,"w").write(sa); open(b,"w").write(sb); lock=f"KSL2\nentry {a}\nmodule a {a}\nmodule h {b}\nfile {h(sa)} {a}\nfile {h(sb)} {b}\n"; open(d+"/l.ksl","w").write(lock)
            L=["--source-lock",d+"/l.ksl","--source-lock-sha256",h(lock)]; cc=o.compiler; mac=["--target","aarch64-macos","--output"]
            R=[("check",chk,run(cc,"check",f,"--entry-main")),("library check","",run(cc,"check",f)),("library compile","",run(cc,"compile",f,*mac,d+"/k0")),
               ("macOS",prog,run(cc,"compile",f,*mac,d+"/k1","--entry-main")),("project check",chk,run(cc,"check",a,*L,"--entry-main")),
               ("macOS project",prog,run(cc,"compile",a,*mac,d+"/k2",*L,"--entry-main")),("macOS project, objects",prog,run(cc,"compile",a,*mac,d+"/k3",*L,"--entry-main","--object-dir",d+"/obj")),
               ("macOS project, objects again",prog,run(cc,"compile",a,*mac,d+"/k4",*L,"--entry-main","--object-dir",d+"/obj")),
               ("Linux project",prog,run(cc,"compile",a,"--target","x86_64-linux","--output",d+"/k5","--format","kx64-v1",*L))]
            for t,x in (("x86_64-linux",["--format","static"]),("aarch64-linux",["--format","static"]),("wasm32-browser",[]),("wasm32-wasi",[]),("js-browser",[])): R.append((t,prog,run(cc,"compile",f,"--target",t,"--output",f"{d}/{t}",*x)))
            if o.host: R+=[("amu check",chk,run(o.host,"check",f)),("amu compile",prog,run(o.host,"compile",f,"-o",d+"/out")),("amu run",prog,run(o.host,"run",f))]
            return k,R
        for k,R in ex.map(one,C):
            for route,want,(rc,text) in R:
                n+=1; good=(rc==1 and text=="amu: EABI "+want+"\n") if want else rc==0
                if not good: bad.append((k,route)); print("DIFFER",k,"|",route,"| want",repr(want or "ok"),"| got",rc,repr(text[-160:]))
    print("PASS" if not bad else "FAIL",n-len(bad),"of",n); sys.exit(1 if bad else 0)
main()
