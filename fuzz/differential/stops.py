"""Programs that stop, and the sentence that every system must print for them (KOTOBA-1080, docs/adr/0430-a-stop-says-why.md).

  stops.py --compiler AMU [--arm-compiler AMU] [--arm-run qemu-aarch64-static] [--node NODE]      Linux x86-64, arm64, Wasm, JS
  stops.py --macos bin/amu                                                                       macOS, single programs
"""
import argparse,concurrent.futures as cf,json,os,re,shlex,subprocess,sys,tempfile,time
A=argparse.ArgumentParser(); A.add_argument("--compiler"); A.add_argument("--arm-compiler"); A.add_argument("--arm-run"); A.add_argument("--node"); A.add_argument("--macos"); A.add_argument("--only",default="")
A.add_argument("--fuel",default="4000000000"); A.add_argument("--traps",type=int,default=0); A.add_argument("--seed",type=int,default=0)
H=os.path.dirname(os.path.abspath(__file__))
M=lambda b,d="":f"(ns a (:export [main]))\n{d}\n(defn main [] :i64 {b})\n"
V="(defn- zero [] :i64 (- (string-length \"abc\") 3))\n"
def dmap(n): return "(document-map"+"".join(f' "k{i}" (document-i64 {i})' for i in range(n))+")"
R="(document-edn-read %s)"
def rd(text): return "(document-count (document-edn-read "+json.dumps(text)+"))"
NEST="(defn- nest [d :document n :i64] :document (if (= n 0) d (nest (document-vector d) (- n 1))))\n"
GROW="(defn- grow [d :document n :i64] :document (if (= n 0) d (grow (document-vector-conj d (document-i64 n)) (- n 1))))\n"
C={ # name: program, sentence after "program stopped: " (None = runs and answers the number in the third field)
 "vector-at":(M("(vector-at [1 2 3] (+ 7 (zero)))",V),"position outside a vector, list or string"),
 "vector-at-negative":(M("(vector-at [1 2 3] (- (zero) 1))",V),"position outside a vector, list or string"),
 "vector-assoc":(M("(vector-count (vector-assoc [1 2 3] (+ 9 (zero)) 5))",V),"position outside a vector, list or string"),
 "substring":(M('(string-length (string-substring "abc" 2 (+ 9 (zero))))',V),"position outside a vector, list or string"),
 "code-point":(M('(string-code-point-at "abc" (+ 3 (zero)))',V),"position outside a vector, list or string"),
 "divide":(M("(quot 5 (zero))",V),"division by zero"),
 "remainder":(M("(rem 5 (zero))",V),"division by zero"),
 "assert":(M("(let [a (assert (= 1 (zero)))] 1)",V),"assert was false"),
 "convert":(M("(f64-to-i64-truncating (f64-from-bits (+ 9218868437227405312 (zero))))",V),"number does not fit in an integer"),
 "overflow":(M("(quot (- -9223372036854775807 (+ 1 (zero))) (- (zero) 1))",V),"number does not fit in an integer"),
 "memory":(M("(loop [n 0 t 0] (if (= n 4000) t (recur (+ n 1) (+ t (vector-count (vector-alloc 1000000))))))"),"out of memory"),
 "recursion":(M("(deep 0)","(defn- deep [n :i64] :i64 (+ 1 (deep (+ n 1))))"),"recursion too deep"),
 "recursion-frames":(M("(deep 0 1 2 3)","(defn- deep [n :i64 a :i64 b :i64 c :i64] :i64 (let [x (deep (+ n 1) (* a 3) (+ b n) (* c b))] (+ x (* a b) (* b c) n)))"),"recursion too deep"),
 "recursion-mutual":(M("(f 0)","(defn- f [n :i64] :i64 (+ 1 (g (+ n 1))))\n(defn- g [n :i64] :i64 (+ 2 (f (+ n 1))))"),"recursion too deep"),
 "apply":(M("(apply (fn-ref f) (list 1 2 (zero)))",V+"(defn- f [a :i64 b :i64] :i64 (+ a b))"),"apply with the wrong number of arguments"),
 "byte":(M("(string-length (string-from-utf8 (bytes-from-vector-i64 [65 (+ 256 (zero))])))",V),"a byte must be between 0 and 255"),
 "utf8":(M("(string-length (string-from-utf8 (bytes-from-vector-i64 [65 (+ 200 (zero)) 65])))",V),"the bytes are not UTF-8 text"),
 "needle":(M('(string-index-of "abc" (string-substring "abc" (zero) 0))',V),"the text to look for is empty"),
 "inside":(M('(string-code-point-at "aéb" (+ 2 (zero)))',V),"position inside a character"),
 "inside-substring":(M('(string-length (string-substring "aéb" 0 (+ 2 (zero))))',V),"position inside a character"),
 "upper":(M('(string-length (string-upper "é"))'),"only ASCII letters can change between upper and lower case"),
 "alloc":(M("(vector-count (vector-alloc (- (zero) 1)))",V),"a vector cannot have a negative length"),
 "vectors-used-up":(M("(loop [v [0] n 0] (if (= n 6000000) (vector-count v) (recur (vector-conj [n] 1) (+ n 1))))"),"out of memory"),
 "maps-used-up":(M("(loop [m {1 1} n 0] (if (= n 6000000) (count m) (recur (assoc m 1 n) (+ n 1))))"),"out of memory"),
 "at-in-function":("(ns t (:export [main]))\n(defn- at [v :vector-i64 i :i64] :i64 (vector-at v i))\n(defn main [] :i64 (at [10 20 30] 3))\n","position outside a vector, list or string"),
 "nth":(M("(nth [10 20 30] (+ 3 (zero)))",V),"position outside a vector, list or string"),
 "bytes-at":(M('(bytes-at (string-to-utf8 "abc") (+ 3 (zero)))',V),"position outside a vector, list or string"),
 "assoc!-outside":(M("(vector-count (vector-assoc! [1 2] (+ 2 (zero)) 5))",V),"position outside a vector, list or string"),
 "loop-one-too-far":("(ns t (:export [main]))\n(defn- sum [v :vector-i64] :i64 (loop [i 0 t 0] (if (> i (vector-count v)) t (recur (+ i 1) (+ t (vector-at v i))))))\n(defn main [] :i64 (sum [1 2 3]))\n","position outside a vector, list or string"),
 "alloc-huge":(M("(vector-count (vector-alloc (+ 999999999999 (zero))))",V),"out of memory"),
 "map-40":(M("(loop [m {0 0} i 1] (if (= i 40) (count m) (recur (assoc m i i) (+ i 1))))"),None,40),
 "set-40":(M("(loop [s (typed-set-new [:set :i64]) i 0] (if (= i 40) (count s) (recur (conj s i) (+ i 1))))"),None,40),
 "large-maps-used-up":(M("(loop [m {1 1} n 0] (if (= n 9000000) (count m) (recur (assoc m (rem n 40) n) (+ n 1))))"),"out of memory"),
 "large-map-twice":(M("(count (typed-map-new [:map :i64 :i64] 1 1 (+ 1 (zero)) 2))",V),"the same key twice in a map"),
 "large-map-nth":(M("(nth (loop [s (typed-set-new [:set :i64]) i 0] (if (= i 40) s (recur (conj s i) (+ i 1)))) (+ 40 (zero)))",V),"position outside a vector, list or string"),
 "string-memory":(M('(loop [s "abcdefgh" n 0] (if (= n 60) (string-length s) (recur (string-concat s s) (+ n 1))))'),"out of memory"),
 "doc-contains-set":(M('(if (document-contains (document-set (document-i64 1) (document-i64 2)) (document-i64 2)) 1 0)'),None,1),
 "doc-count-nil":(M("(document-count (document-null))"),None,0),
 "doc-conj-32":(M("(document-count (grow (document-vector) 32))",GROW),None,32),
 "doc-conj-33":(M("(document-count (grow (document-vector) 33))",GROW),"document-vector-conj: one vector, list, set or map can hold at most 32 items"),
 "doc-nest":(M("(document-count (nest (document-vector) 200))",NEST),"a document: values can be nested at most 32 levels deep"),
 "doc-get-vector":(M('(if (option-some?-of [:option :document] (document-get (document-vector (document-i64 1)) (document-string "a"))) 1 0)'),"document-get: this value is not a map"),
 "doc-remove":(M("(document-count (document-vector-remove (document-vector) (zero)))",V),"document-vector-remove: position outside the vector"),
 "doc-count-number":(M("(document-count (document-i64 5))"),"document-count: this value is not a vector, list, set or map"),
 "read-short":(M(rd("[1 2")),"document-edn-read: the text ends too early"),
 "read-empty":(M(rd("")),"document-edn-read: the text ends too early"),
 "read-after":(M(rd("[1] 2")),"document-edn-read: text after the end of the value"),
 "read-bracket":(M(rd("[1 2}")),"document-edn-read: a closing bracket that does not match"),
 "read-key":(M(rd("{:a}")),"document-edn-read: a key without a value"),
 "read-twice":(M(rd("{:a 1 :a 2}")),"document-edn-read: the same key or item twice"),
 "read-set-twice":(M(rd("#{1 1}")),"document-edn-read: the same key or item twice"),
 "read-escape":(M(rd('"a\\q"')),"document-edn-read: unknown escape in a string"),
 "read-big":(M(rd("99999999999999999999")),"document-edn-read: number does not fit in an integer"),
 "pair-end-first":(M("(first (rest (cons 1 0)))"),"position outside a vector, list or string"),
 "pair-end-rest":(M("(rest (rest (cons 1 0)))"),"position outside a vector, list or string"),
 "pair-end-second":(M("(second (cons 1 0))"),"position outside a vector, list or string"),
 "pair-first-of-0":(M("(pair-first (zero))",V),"position outside a vector, list or string"),
 "pair-second-of-0":(M("(pair-second (zero))",V),"position outside a vector, list or string"),
 "pair-first-of-number":(M("(pair-first (+ 77 (zero)))",V),"position outside a vector, list or string"),
 "hash-of-large-number":(M('(string-length (document-sha256 (document-edn-read "1e400")))'),"a document: a number is outside the range of :f64"),
}
# A capability the program was not given. The exit code is 126 here and 120 for every other stop.
CAPS=[":hash/sha256",":clock/now",":process/spawn",":entropy/draw",":env/read",":fs/browse",":fs/app-data",":sys/cwd",":io/read",":gpu/compute",":net/listen",":net/accept",":net/dial",":net/read",":net/write"]
for c in CAPS: C["cap"+c.replace("/","-").replace(":","-")]=(M(f'(string-length (typed-cap-call {c} :string :string "x"))'),f"it asked for {c}, which is not allowed")
C.update({
 "cap-perform":(M("(perform :clock/now 0)"),"it asked for :clock/now, which is not allowed"),
 "cap-deep":(M('(reduce + 0 (map (fn [i] (if (= i 3) (string-length (typed-cap-call :net/dial :string :string "x")) i)) [1 2 3]))'),"it asked for :net/dial, which is not allowed"),
 "cap-after-other-work":(M("(let [v (vector-assoc! (vector-alloc 9) 8 7)] (+ (vector-at v 8) (perform :clock/now 0)))"),"it asked for :clock/now, which is not allowed"),
 "stop-before-cap":(M("(+ (quot 5 (zero)) (perform :clock/now 0))",V),"division by zero"),
})
# used-up fuel; a macOS program has no limit
FUEL={"fuel":(M("(loop [i 0] (if (= i 100000000) i (recur (+ i 1))))"),"it used up its fuel of 1000 steps; set KEXE_FUEL to a larger number for more (in a browser: the option fuel)")}
# only macOS copies the vector for every conj, so only there this loop needs more memory than a program can have
MACOS={"conj-memory":(M("(vector-count (loop [v [0] n 0] (if (> n 40000) v (recur (conj v n) (+ n 1)))))"),"out of memory")}
# amu run always gives standard input
MACOS["cap-io-read"]=(M('(string-length (typed-cap-call :io/read :string :string ""))'),None,0)
def call(a,D,env=None,t=60):
    try: r=subprocess.run(a,cwd=D,env={"PATH":"/usr/bin:/bin","KEXE_ALLOW":"-","KEXE_CAP_RESOURCES_35":D,"TMPDIR":D,"HOME":D,**(env or {})},capture_output=True,timeout=t)
    except subprocess.TimeoutExpired: return "timeout",""
    return r.returncode,(r.stdout+r.stderr).decode("utf8","replace")
ANY="any sentence"
def said(t,code=None):
    m=re.search(r"program stopped: (.*)",t)
    right=126 if m and m[1].startswith("it asked for ") else 120
    if m: return m[1] if code==right and (":status :trap" not in t or f":exit {right} " in t) else f"{m[1]} (exit {code})"
    m=re.search(r":status :ok :result (-?\d+)",t) or re.fullmatch(r"\s*(-?\d+)\s*",t)
    return int(m[1]) if m else "? "+t[-200:]
def tables(path,names):
    t=open(os.path.join(H,"../..",path)).read()
    return [re.findall(r'\n    (\d+) ("[^"]*")',re.search(rf"\(defn- {x} .*?\n\(defn",t,re.S)[0]) for x in names]
def main():
    o=A.parse_args(); bad=n=0
    if os.path.exists(H+"/../../seed/02-io.kotoba") and tables("seed/02-io.kotoba",["io-stop-text","io-stop-op","io-stop-why","io-cap-name"])!=tables("seed/macos-fs2-runtime-packager.kotoba",["mh-stop-text","mh-stop-op","mh-stop-why","mh-cap-name"]):
        bad+=1; print("DIFFER the sentences of seed/02-io.kotoba and of the macOS packager")
    if o.macos and o.only in "outside-signal":   # one signal from outside ends a program, as without the handler
        with tempfile.TemporaryDirectory(prefix="amu-stops-") as D:
            D=os.path.realpath(D); open(D+"/spin.kotoba","w").write(M("(loop [i 0] (if (< i 0) i (recur (bit-and (+ i 1) 1023))))"))
            c=call([os.path.abspath(o.macos),"compile",D+"/spin.kotoba","-o",D+"/spin"],D)
            for g in (4,5,10,11):
                p=subprocess.Popen([D+"/spin"],env={"KEXE_ALLOW":"-"},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(0.5); p.send_signal(g)
                try: e=p.wait(5)
                except subprocess.TimeoutExpired: p.kill(); e="still running"
                n+=1
                if e!=-g: bad+=1; print("DIFFER signal",g,"from outside | got",e,c[1][-200:])
    if o.macos: C.update(MACOS)
    if not o.macos: C.update(FUEL)
    if o.traps:   # programs of gen.py that stop somewhere: any stop needs a sentence, the same one everywhere
        import gen
        C.clear()
        for s in range(o.seed,o.seed+o.traps):
            src,want=gen.prog(s,"trap"); C[f"trap-{s}"]=(src,ANY if want=="TRAP" else int(want))
    with tempfile.TemporaryDirectory(prefix="amu-stops-") as D, cf.ThreadPoolExecutor(8 if o.compiler else 2) as ex:
        D=os.path.realpath(D)
        def one(k):
            src,want,*num=C[k]; f=f"{D}/{k}"; open(f+".kotoba","w").write(src); out={}
            if o.macos: z=call([os.path.abspath(o.macos),"run",f+".kotoba"],D); out["macos"]=said(z[1],z[0])
            for t,cc,args in ([("x86_64-linux",o.compiler,["--format","static"]),("aarch64-linux",o.arm_run and (o.arm_compiler or o.compiler),["--format","static"]),("wasm32-browser",o.node and o.compiler,[]),("js-browser",o.node and o.compiler,[])] if o.compiler else []):
                if not cc: continue
                p=f"{f}.{t}"+(".js" if t[0]=="j" else ""); c=call([os.path.abspath(cc),"compile",f+".kotoba","--target",t,"--output",p,*args],D,{"KEXE_ALLOW":"35,37,38,39","KEXE_STACK_BYTES":"8388608"})
                if c[0]:
                    if not (t=="js-browser" and "E7101" in c[1]): out[t]="refused "+c[1][-200:]
                    continue
                if "linux" in t: os.chmod(p,0o755); r=call([*(shlex.split(o.arm_run) if t[0]=="a" else []),p],D,{"KEXE_STRUCTURED_REPORT":"1","KEXE_FUEL":"1000" if k=="fuel" else o.fuel},300 if t[0]=="a" else 60)   # an emulator is slow
                else: r=call([o.node,"--no-warnings",H+"/web.mts","1000" if k=="fuel" else o.fuel,p],D); w=[json.loads(l) for l in r[1].splitlines() if l.startswith('{"file')]; r=(w[0]["exit"],w[0]["text"]) if w else r
                out[t]=said(r[1],r[0])
            return k,(want if want is not None else (num or [None])[0]),out
        for k,want,out in ex.map(one,[k for k in C if o.only in k]):
            if want==ANY: want=next((g for g in out.values() if isinstance(g,str) and g[:1]!="?" and not g.startswith("refused")),ANY)
            for t,g in out.items():
                n+=1
                if g!=want: bad+=1; print("DIFFER",k,t,"| want",repr(want),"| got",repr(g))
    print("PASS" if not bad else "FAIL",n-bad,"of",n); sys.exit(1 if bad else 0)
main()
