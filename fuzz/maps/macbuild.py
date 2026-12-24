"""macbuild.py DIR COMPILER PACKAGER NAME [SYMBOL]: DIR/NAME.kotoba -> DIR/NAME.macho (native tools, FD3 = DIR)"""
import os,re,subprocess,sys
E={"PATH":"/usr/bin:/bin","LANG":"C"}
def fd3(d):
    f=os.open(d,os.O_RDONLY|os.O_DIRECTORY)
    if f!=3: os.dup2(f,3)
def run(a,d,t=600): return subprocess.run([str(x) for x in a],cwd=d,env={**E,"TMPDIR":d},pass_fds=[3],capture_output=True,timeout=t)
def build(C,P,d,n,sym="main"):
    r=run([C,"compile",n+".kotoba","--target","aarch64-macos","--output",n+".kseed"],d)
    if r.returncode: return (r.stdout+r.stderr).decode(errors="replace")
    r=run([C,"extract-native",n+".kseed","--symbol",sym,"--output",n+".raw"],d); m=re.search(rb":offset (\d+), :length (\d+), :arity 0}",r.stdout)
    if not m: return "extract "+(r.stdout+r.stderr).decode(errors="replace")
    r=run([P,n+"-u.macho",n+".raw","fs2-cli-stdio-general",m[1].decode()],d)
    if r.returncode: return "package "+(r.stdout+r.stderr).decode(errors="replace")
    os.chmod(f"{d}/{n}-u.macho",0o755); os.rename(f"{d}/{n}-u.macho",f"{d}/{n}.macho")
    r=run(["/usr/bin/codesign","--force","--sign","-",n+".macho"],d); return None if r.returncode==0 else "sign "+r.stderr.decode()
if __name__=="__main__":
    d=os.path.abspath(sys.argv[1]); fd3(d); e=build(os.path.abspath(sys.argv[2]),os.path.abspath(sys.argv[3]),d,sys.argv[4]); print(e or "ok %d"%os.path.getsize(f"{d}/{sys.argv[4]}.macho"))
