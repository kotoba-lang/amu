"""Programs for the constant-folding rules (proofs/constant-folding): the same operation once with constants, once with
values the compiler cannot know. Results are worked out here in Python, like in gen.py.

prog(seed) returns (source, result). `python3 fold.py DIR` writes the fixed cases fold-*.kotoba.
"""
import os,random,sys
from gen import BIN,CMP,M,SP,quot,w
MIN,MAX=-(1<<63),(1<<63)-1
EDGE=[0,1,-1,2,3,-2,MAX,MIN,MAX-1,MIN+1,4095,4096,-4095,-4096,-4097,1<<31,1<<32,-(1<<32),0x5555555555555555,w(0xaaaaaaaaaaaaaaaa),w(0xf0f0123456789abc)]
COUNTS=[0,1,31,32,62,63,64,65,96,127,128,191,-1,-63,-64,-65,MIN,MAX]
SHIFTS=["i64-shift-left","u64-shift-right","i64-shift-right"]; ALU=[o for o in BIN if o not in SHIFTS]
HEAD=";; expect: 7\n;; {0}\n(ns t (:export [main]))\n"
def checks(name,tests):  # each test is (expression, value); the function counts the wrong ones
    body=" ".join(f"(if (= {e} {v}) 0 1)" for e,v in tests); return f"(defn- {name} [] :i64 (+ {body}))\n"
def program(note,groups,extra="",calls=(),here=()):  # here: tests that stand in main itself, which the older ARM64 writer (gn-*) compiles
    out=[];names=[]
    for k in range(0,len(groups),12): names.append(f"c{k//12}"); out.append(checks(names[-1],groups[k:k+12]))
    terms=[f"({n})" for n in names]+list(calls); tree="0"
    parts=[]
    for k in range(0,len(terms),12): parts.append(f"(defn- s{k//12} [] :i64 (+ 0 0 {' '.join(terms[k:k+12])}))\n")
    return HEAD.format(note)+extra+"".join(out)+"".join(parts)+f"(defn main [] :i64 (+ 7 {' '.join([f'(s{k})' for k in range(len(parts))]+[f'(if (= {e} {v}) 0 1)' for e,v in here])}))\n"
def over(name,expr,f,xs):  # expr of an unknown x, for every x of a vector; the loop hides the values from the compiler
    es=[f(x) for x in xs]
    return (f"(defn- {name} [xs :vector-i64 es :vector-i64] :i64\n  (loop [i 0 bad 0] (if (>= i {len(xs)}) bad (let [x (vector-at xs i)] (recur (+ i 1) (if (= {expr} (vector-at es i)) bad (+ bad 1)))))))\n",
            f"({name} [{' '.join(map(str,xs))}] [{' '.join(map(str,es))}])")
def cases():
    P=[(a,b) for a in EDGE for b in EDGE]; r=random.Random("fold"); r.shuffle(P)
    yield "fold-values",program("two constants, with wrap-around: + - * and or xor quot",
        [(f"({o} {a} {b})",BIN[o](a,b)) for o in ALU for a,b in P[:22]+[(MAX,1),(MIN,-1),(MIN,1),(-1,1),(MIN,MIN)]]
        +[(f"(+ (- {a} 1) {b})",w(a-1+b)) for a,b in P[22:28]]  # the first operand is a constant only after a fold
        +[(f"(quot {a} {b})",quot(a,b)) for a,b in [(7,2),(-7,2),(7,-2),(-7,-2),(MIN,1),(MIN,2),(MAX,-1),(0,-1),(MIN+1,-1),(MIN,MIN),(MAX,MIN)]])
    yield "fold-shift-counts",program("shifts of a constant by a constant: 0, 63, 64 and more, negative",
        [(f"({o} {a} {c})",BIN[o](a,c)) for o in SHIFTS for a in (1,-1,MIN,w(0xf0f0123456789abc)) for c in COUNTS])
    yield "fold-compare",program("two constants compared as signed numbers; not and bit-not",
        [(f"(if ({o} {a} {b}) 1 0)",int(CMP[o](a,b))) for o in CMP for a,b in P[30:50]+[(MIN,MAX),(MAX,MIN),(-1,0),(0,-1),(5,5)]]
        +[(f"(if (not ({o} {a} {b})) 1 0)",int(not CMP[o](a,b))) for o in CMP for a,b in P[60:66]]+[(f"(bit-not {a})",~a) for a in EDGE]
        +[(f"(let [p {a} q {b}] (if (not= p q) 1 0))",int(a!=b)) for a,b in P[70:76]+[(MIN,MIN),(5,5),(3,5),(5,3)]])
    yield "fold-main",program("constants directly in main: not, bit-not, the comparisons, and one of each operation",[],
        here=[(f"(bit-not {a})",~a) for a in (7,0,MIN)]+[(f"(if ({o} {a} {b}) 1 0)",int(CMP[o](a,b))) for o in CMP for a,b in [(5,5),(-1,0),(0,-1),(MIN,MAX)]]
        +[(f"(if (not ({o} {a} {b})) 1 0)",int(not CMP[o](a,b))) for o in CMP for a,b in [(5,5),(3,5),(5,3)]]
        +[(f"({o} {a} {b})",BIN[o](a,b)) for o in BIN for a,b in [(MIN+5,67),(-9,-3)]]+[("(quot -7 2)",-3)])
    fs=[];cs=[]
    def add(expr,f,xs=EDGE): t,c=over(f"g{len(fs)}",expr,f,xs); fs.append(t); cs.append(c)
    for e in ["(+ x 0)","(+ 0 x)","(- x 0)","(bit-or x 0)","(bit-or 0 x)","(bit-xor x 0)","(bit-xor 0 x)","(* x 1)","(* 1 x)","(quot x 1)","(bit-and x -1)","(bit-and -1 x)",
              "(i64-shift-left x 0)","(i64-shift-left x 64)","(u64-shift-right x 128)","(i64-shift-right x -64)"]:
        add(e,lambda x:x); add(f"(let [y {e}] (- (* y 3) x))",lambda x:w(w(x*3)-x))   # x and the result are both used again
    for e,f in [("(- 0 x)",lambda x:w(-x)),("(i64-shift-left 0 x)",lambda x:0),("(i64-shift-left x 32)",lambda x:w(x<<32)),("(u64-shift-right x 32)",lambda x:(x&(M-1))>>32),
                ("(bit-and x 0)",lambda x:0),("(bit-and 0 x)",lambda x:0),("(bit-and x 1)",lambda x:x&1),("(bit-and 1 x)",lambda x:x&1),("(* x 0)",lambda x:0),("(bit-or x -1)",lambda x:-1),("(bit-xor -1 x)",lambda x:~x),("(quot 1 (bit-or x 1))",lambda x:quot(1,x|1)),("(* x -1)",lambda x:w(-x)),("(quot x -2)",lambda x:quot(x,-2)),
                ("(i64-shift-left x -1)",lambda x:w(x<<63)),("(u64-shift-right x 63)",lambda x:(x&(M-1))>>63)]: add(e,f)
    yield "fold-identity",program("operations that change nothing, and near misses; the operand is used again",[],"".join(fs),cs)
    fs=[];cs=[]
    for k in [1,2,5,4095,4096,4097,-1,-2,-4095,-4096,-4097,MIN,MAX]:
        for o in "+-": add(f"({o} x {k})",lambda x,o=o,k=k:BIN[o](x,k))
        add(f"(+ {k} x)",lambda x,k=k:w(x+k))
    for k in [2,4,8,1<<31,1<<32,1<<62,MIN,3,5,9,(1<<31)+1,(1<<62)+1,MIN+1,6,7,-2,-3,-8,MAX]:
        add(f"(* x {k})",lambda x,k=k:w(x*k)); add(f"(- (* {k} x) x)",lambda x,k=k:w(x*k-x))
        add(f"(+ 100 x (* x {k}))",lambda x,k=k:w(100+x+x*k)); add(f"(let [p (* x {k})] (+ p (bit-xor x p)))",lambda x,k=k:w(w(x*k)+(x^w(x*k))))
    yield "fold-immediate",program("one unknown operand: small constants, and multiplication near a power of two",[],"".join(fs),cs)
    fs=[];cs=[]
    for c in COUNTS:
        for o in SHIFTS: add(f"({o} x {c})",lambda x,o=o,c=c:BIN[o](x,c))
        add(f"(+ x (i64-shift-left x {c}))",lambda x,c=c:w(x+BIN[SHIFTS[0]](x,c))); add(f"(- x (i64-shift-left x {c}))",lambda x,c=c:w(x-BIN[SHIFTS[0]](x,c)))
    for c in (1,31,63): add(f"(+ x (u64-shift-right x {c}))",lambda x,c=c:w(x+BIN[SHIFTS[1]](x,c))); add(f"(- x (i64-shift-right x {c}))",lambda x,c=c:w(x-BIN[SHIFTS[2]](x,c)))
    yield "fold-shift-unknown",program("an unknown operand shifted by a constant: 0, 63, 64 and more, negative; alone and inside + and -",[],"".join(fs),cs)
    for n,(a,b) in {"fold-quot-stop":(1,0),"fold-quot-overflow-stop":(MIN,-1)}.items():
        yield n,f";; expect: TRAP\n;; the result is not used, and folding must not remove the stop\n(ns t (:export [main]))\n(defn main [] :i64 (let [q (quot {a} {b})] 7))\n"
def prog(seed):
    r=random.Random(f"fold:{seed}"); lit=lambda:r.choice(EDGE+COUNTS+SP) if r.random()<.6 else w((1<<r.randint(0,63))+r.choice([0,0,1,-1])) if r.random()<.7 else w(r.getrandbits(64))
    def tree(d,vs):  # mostly constants, so that one fold makes the next one possible
        if d==0 or r.random()<.15:
            if vs and r.random()<.4: n=r.choice(vs); return n,lambda e:e[n]
            k=lit(); return str(k),lambda e:k
        c=r.random(); a,f=tree(d-1,vs); b,g=tree(d-1,vs) if r.random()<.6 else tree(0,[])
        if c<.75: o=r.choice(list(BIN)); return f"({o} {a} {b})",lambda e:BIN[o](f(e),g(e))
        if c<.8:
            k=lit(); k=k if k not in (0,-1) else 1; return f"(quot {a} {k})",lambda e:quot(f(e),k)
        if c<.85: return f"(bit-not {a})",lambda e:~f(e)
        o=r.choice(list(CMP)); x,h=tree(0,vs); return f"(if ({o} {a} {b}) {x} {a})",lambda e:h(e) if CMP[o](f(e),g(e)) else f(e)
    fs=[];cs=[]
    for k in range(14):
        e1,f1=tree(r.randint(1,3),["x"]); e2,f2=tree(r.randint(1,4),["x","y"]); again=r.choice(["x","y"])
        t,c=over(f"g{k}",f"(let [y {e1}] (bit-xor {e2} {again}))",lambda x:(lambda E:f2(E)^E[again])({"x":x,"y":f1({"x":x})}),[lit() for _ in range(9)]); fs.append(t); cs.append(c)
    here=[(e,f({})) for e,f in (tree(r.randint(1,2),[]) for _ in range(8))]
    return program(f"seed {seed}",[],"".join(fs),cs,here),"7"
if __name__=="__main__":
    for name,text in cases(): open(os.path.join(sys.argv[1],name+".kotoba"),"w").write(text)
