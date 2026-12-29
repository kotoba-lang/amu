"""Build compilers with one wrong rule each and run the fold programs with them: each must give a wrong result.

  broken_compilers.py COMPILER WORKDIR [K/N]     on Linux x86-64 with qemu-aarch64-static; 2/4: the second quarter

COMPILER is an amu for Linux x86-64 that can build seed/FULL-MANIFEST. "T2 off" is the compiler with (def t2-on 0): the
older ARM64 code writer then compiles every function, and gn-bin-imm is used for add, subtract and shift too.
"""
import concurrent.futures as cf,os,shutil,subprocess,sys
from pathlib import Path
T=str(Path(__file__).resolve().parents[3]); sys.path.insert(0,T+"/proofs"); sys.dont_write_bytecode=True
import test_generate_rules as t
COMPILER,W=map(os.path.abspath,sys.argv[1:3])
names=[l for l in open(T+"/seed/FULL-MANIFEST").read().split("\n") if l and l[0]!="#"]
full="".join(open(T+"/"+n).read()+"\n" for n in names); off=t.once("(def t2-on 1)","(def t2-on 0)")(full)
SH="(i64-shift-left x (bit-and y 63))"
OLD=[("","",""),("pow2","(= (bit-and k (- k 1)) 0)","(> k 1)"),("fold-arm64","(* x y)","(+ x y)"),("fold-arm64",SH,SH.replace("63","31")),("fold-arm64","(bit-or x y)","(bit-xor x y)"),
 ("fold-arm64","(not (and (= y -1) (= x -9223372036854775808)))","true"),
 ("immediate-kinds-1-2","(> k -4096)","(> k -9000)"),("immediate-kinds-4-6","(> (gn-pow2 k) 0)","(> k 0)"),("immediate-kinds-4-6","(> (gn-pow2 (dec k)) 0)","(> k 0)"),
 ("immediate-arms-1-2","(>= k 0) (< k 0)","(< k 0) (>= k 0)"),("immediate-arms-1-2","(bit-and k 63)","(bit-and k 31)"),("immediate-arms-1-2","gn-e-lsl","gn-e-lsr"),("immediate-arms-1-2","gn-e-lsr","gn-e-asr"),("immediate-arms-1-2","gn-e-asr","gn-e-lsr"),
 ("immediate-arms-4-6","(gn-pow2 k)","(inc (gn-pow2 k))"),("immediate-arms-4-6","(gn-pow2 (dec k))","(gn-pow2 (inc k))"),
 *[("compare-old-arm64",a,b) for a,b in [("(= x y)","(<= x y)"),("(< x y)","(<= x y)"),("(> x y)","(>= x y)"),("(<= x y)","(< x y)"),("(>= x y)","(> x y)")]],
 ("unary-old-arm64","(bit-xor v 1)","(bit-or v 1)"),("unary-old-arm64","(bit-not v)","v")]
MAIN=[q for q in OLD if q[0].endswith("-old-arm64")]   # also with T2 on: the older writer compiles a main that is only one operation
C=lambda a,b:("compare-arm64",a,b)
I=lambda a,b:("identity-arm64",a,b)
T2=[("fold-arm64","(gn-fl-bop? bop) false","(gn-fl-bop? bop) (not= bop BOP-QUOT)"),("late-add-sub","(* x t2-vw)","(* v t2-vw)"),("pow2","(= (bit-and k (- k 1)) 0)","(> k 1)"),("fold-arm64","(* x y)","(+ x y)"),("fold-arm64",SH,SH.replace("63","31")),("fold-arm64","(bit-and x y)","(bit-or x y)"),("fold-arm64","(bit-or x y)","(bit-xor x y)"),("fold-arm64","(bit-xor x y)","(bit-or x y)"),
 ("fold-arm64","(quot x y)","(* x y)"),("fold-arm64","(i64-shift-right x (bit-and y 63))","(u64-shift-right x (bit-and y 63))"),("fold-arm64","(not (and (= y -1) (= x -9223372036854775808)))","true"),
 C("(= x y)","(<= x y)"),C("(< x y)","(<= x y)"),C("(> x y)","(>= x y)"),C("(not= x y)","(< x y)"),C("(>= x y)","(> x y)"),("unary-arm64","(bit-not x)","(- 0 x)"),
 I("(= ky 0) (or ","(= ky 0) (or (= bop BOP-AND) "),I("(= kx 0) (or ","(= kx 0) (or (= bop BOP-SUB) "),I("(bit-and ky 63)","(bit-and ky 31)"),I("(= ky 1)","(= ky 2)"),I("(= kx 1)","(= kx 2)"),I("(= ky -1)","(= ky 1)"),I("(= kx -1)","(= kx 1)"),
 ("scaled-multiply","(> (gn-pow2 (t2-kval M b)) 0)","(> (t2-kval M b) 2)"),("scaled-multiply","(> (gn-pow2 (t2-kval M a)) 0)","(> (t2-kval M a) 2)"),("scaled-shift-left","BOP-SHL","BOP-USHR"),
 ("scaled-shift","(bit-and k 63)","(bit-and k 31)"),("scaled-shift","(gn-pow2 k)","(inc (gn-pow2 k))"),
 ("late-add-sub","(enc-add-i d rreg ky)","(enc-sub-i d rreg ky)"),("late-add-sub","(enc-sub-i d rx (- 0 ky))","(enc-add-i d rx (- 0 ky))"),("late-add-sub","(enc-add-i d rx (- 0 ky))","(enc-sub-i d rx (- 0 ky))"),("late-add-sub","(< ky 4096)","(< ky 9000)"),("late-add-sub","(> ky -4096)","(> ky -9000)"),
 ("late-shift","(bit-and ky 63)","(bit-and ky 31)"),("late-shift","gn-e-lsl","gn-e-lsr"),("late-shift","gn-e-asr","gn-e-lsr"),("late-multiply","(> (gn-pow2 ky) 0)","(> ky 0)"),("late-multiply","(> (gn-pow2 (dec ky)) 0)","(> ky 0)")]
X=[("fold-x86-64",a,b) for a,b in [("(+ lv rv)","(- lv rv)"),("(- lv rv)","(- rv lv)"),("(bit-and lv rv)","(bit-or lv rv)"),("(bit-or lv rv)","(bit-xor lv rv)"),("(bit-xor lv rv)","(bit-or lv rv)"),("(i64-shift-left lv (bit-and rv 63))","(i64-shift-left lv (bit-and rv 31))"),("(u64-shift-right lv","(i64-shift-right lv"),("(i64-shift-right lv","(u64-shift-right lv")]]
Q=[("T2 off",off,"macos-code",*q) for q in OLD]+[("T2 on",full,"macos-code",*q) for q in MAIN+T2]+[("x86-64",full,"x86_64-linux",*q) for q in X]
def one(k):
    v,s,tg,b,old,new=Q[k]; d=f"{W}/{k}"; shutil.rmtree(d,ignore_errors=True); os.makedirs(d)
    open(d+"/full.kotoba","w").write(t.in_block(b,old,new)(s) if b else s)
    r=subprocess.run([COMPILER,"compile","full.kotoba","--target","x86_64-linux","--output","F.elf","--format","static"],cwd=d,env={"PATH":"/usr/bin:/bin","KEXE_CAP_RESOURCES_35":d},capture_output=True,text=True)
    if r.returncode: return f"{v} | {b} | {old} -> {new} | COMPILER NOT BUILT {(r.stdout+r.stderr)[-150:]}"
    os.chmod(d+"/F.elf",0o755)
    r=subprocess.run([sys.executable,T+"/fuzz/differential/run.py","--compiler",d+"/F.elf","--target",tg,"--mode","fold","--count","60","--jobs","2","--cases",T+"/fuzz/differential/cases"],capture_output=True,text=True)
    shutil.rmtree(d); w=[l.split()[2] for l in r.stdout.split("\n") if l.startswith(("WRONG case","refused case"))]; z=r.stdout.strip().split("\n")[-1]
    return f"{v} | {b or 'nothing changed'} | {old} -> {new} | {' '.join(w) or 'no case'} | {z}"
if len(sys.argv)>3: k,n=map(int,sys.argv[3].split("/")); Q=Q[k-1::n]
with cf.ThreadPoolExecutor(min(10,os.cpu_count())) as e:
    for f in cf.as_completed([e.submit(one,k) for k in range(len(Q))]): print(f.result(),flush=True)
print("done",len(Q))
