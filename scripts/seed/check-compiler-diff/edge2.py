"""edge2.py: exact limits. Yields (name, source)."""
import random
def labels(k,sir=0): # k ifs in one function: each makes a fixed number of labels
    b="x"
    for q in range(k): b=f"(if (= x {q}) {q+7} {b})"
    return b
def all_():
    r=random.Random(5)
    for k in list(range(0,40))+[60,61,62,63,64,65,66,100,120,126,127,128,129,130,200,254,255,256,257,258]: yield f"ifs{k}",f"(defn- f [x :i64] :i64 {labels(k)})\n(defn main [] :i64 (f 5))\n"
    for k in range(0,40): yield f"sir{k}",f"(defn main [] :i64 {'(+ 1 '*k}2{')'*k})\n"          # SIR sizes across 64 for every shape
    for k in range(0,40): yield f"sirp{k}","(defn- f [x :i64] :i64 "+"(+ x "*k+"x"+")"*k+")\n(defn- g [x :i64] :i64 (if (> x 3) (f x) 9))\n(defn main [] :i64 (g 5))\n"
    for np in range(0,14):
        ps=[f"p{i}" for i in range(np)]
        for live in range(max(np,1),36):
            for call in (0,1):
                b=" ".join(f"w{i} ({'+-*'[i%3]} {ps[i%np] if np else i+3} {('w%d'%(i-1)) if i else 11})" for i in range(live)); t="(g 4)" if call else "0"
                for i in r.sample(range(live),live): t=f"(bit-xor (* {t} 3) w{i})"
                yield f"press-p{np}-v{live}-c{call}",f"(defn- g [x :i64] :i64 (if (> x 5) (g (- x 1)) (loop [i 0 a x] (if (> i 9) a (recur (inc i) (* a 3))))))\n(defn- f [{' '.join(p+' :i64' for p in ps)}] :i64 (let [{b}] {t}))\n(defn main [] :i64 (f{''.join(' %d'%(i*7) for i in range(np))}))\n"
    for np in range(0,12):  # pure use of parameters, one block, tail calls, one argument of every kind
        ps=[f"p{i}" for i in range(np)]; P=" ".join(p+" :i64" for p in ps)
        for j,body in enumerate(["7"]+[f"(h {p})" for p in ps]+["(h 7)","(h 123456789012)","(+ 1 (h 3))","(+ (h 0) (h 1))"]+[f"(+ {p} (h {p}))" for p in ps]+[f"(+ {p} (h (* {p} 5)))" for p in ps]):
            yield f"one-p{np}-{j}",f"(defn- h [x :i64] :i64 (loop [i 0 a x] (if (> i 9) a (recur (inc i) (quot (* a 3) 7)))))\n(defn- f [{P}] :i64 {body})\n(defn main [] :i64 (f{' 3'*np}))\n"
    for n in (1,2,3,62,63,64,65,254,255,256,257,510,511,512,513,514,1022,1023,1024,1025):
        for shape in ("one","two","call","vec"):
            f=[]
            for i in range(n):
                f.append({"one":f"(defn- f{i} [x :i64] :i64 (+ (* x {i}) {i*3}))","two":f"(defn- f{i} [x :i64] :i64 (if (> x {i}) (* x 3) {i}))","call":f"(defn- f{i} [x :i64 y :i64] :i64 "+(f"(+ (f{i-1} x {i}) y)" if i else "(* x y)")+")","vec":f"(defn- f{i} [v :vector-i64 x :i64] :i64 (+ (vector-at v {i%8}) x))"}[shape])
            last=n-1; m={"one":f"(f{last} 3)","two":f"(f{last} 3)","call":f"(f{last} 3 4)","vec":f"(let [v (vector-alloc 8)] (+ (f0 v 1) (f{last} v 2)))"}[shape]
            yield f"fns{n}-{shape}","\n".join(f)+f"\n(defn main [] :i64 {m})\n"
    for k in (50,63,64,100,127,128,200,253,254,255,256): # chains of lets: number of values of T2 (2048) and blocks (256)
        yield f"vals{k*8}",f"(defn- f [x :i64] :i64 (let [{' '.join(f'a{i} (bit-xor (* {chr(97)}{i-1} {i+3}) x)' if i else 'a0 x' for i in range(k*8))}] a{k*8-1}))\n(defn main [] :i64 (f 5))\n"
        yield f"seqloops{k}","(defn- f [x :i64] :i64 (let ["+" ".join(f"a{i} (if (> {'a%d'%(i-1) if i else 'x'} {i}) (+ x {i}) {i})" for i in range(k))+f"] a{k-1}))\n(defn main [] :i64 (f 5))\n"
