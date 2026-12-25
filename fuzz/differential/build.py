"""Build the compiler from the source in this repository with an older one, for run.py. On Linux:

  build.py COMPILER OUT [TARGET]   COMPILER is usually bin/amu-linux-x86_64; OUT is the new compiler, a file for TARGET,
                                   x86_64-linux (without it) or aarch64-linux

A pinned compiler does not have the changes of a branch before its pins are made. This one has them.
"""
import os,subprocess,sys,tempfile
T=os.path.abspath(__file__+"/../../.."); compiler,out=map(os.path.abspath,sys.argv[1:3]); target=(sys.argv[3:] or ["x86_64-linux"])[0]
with tempfile.TemporaryDirectory(prefix="amu-build-") as D:
    with open(T+"/seed/FULL-MANIFEST") as m: names=[l.strip() for l in m if l.strip() and l[0]!="#"]
    with open(D+"/full.kotoba","w") as f:
        for n in names:
            with open(f"{T}/{n}") as g: f.write(g.read()+"\n")
    r=subprocess.run([compiler,"compile","full.kotoba","--target",target,"--output","amu","--format","static"],cwd=D,env={"PATH":"/usr/bin:/bin","KEXE_CAP_RESOURCES_35":D},capture_output=True,text=True)
    if r.returncode: sys.exit(f"the compiler was not built: {(r.stdout+r.stderr)[-500:]}")
    with open(D+"/amu","rb") as f: b=f.read()
with open(out,"wb") as f: f.write(b)
os.chmod(out,0o755); print("built",sys.argv[2],len(b),"bytes")
