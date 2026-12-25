"""mixf.py: one file with many functions of very different shapes in random order: stale tables of the function before"""
import random,re,t2f
def vecf(r,n,callees):
    k=r.randint(1,4); ps=[f"v{i}" for i in range(k)]; q=r.randint(0,3); xs=[f"n{i}" for i in range(q)]; e=xs or ["5"]; g=t2f.F(r,[]); m=[r.randint(1,9) for _ in ps]
    at=lambda:(lambda i:f"(vector-at {ps[i]} {r.randint(0,m[i]) if r.random()<.85 else '(bit-and '+r.choice(e)+' 7)'})")(r.randrange(k))
    def x(d):
        z=r.random()
        if d<=0 or z<.35: return at() if r.random()<.75 else g.a(e)
        if z<.7: return f"({r.choice(t2f.BIN)} {x(d-1)} {x(d-1)})"
        if z<.85: return f"(if ({r.choice(t2f.CMP)} {x(d-1)} {g.a(e)}) {x(d-1)} {x(d-1)})"
        if callees and z<.93: return f"({r.choice(callees)} {x(d-1)})"
        return f"(+ {x(d-1)} (vector-count {r.choice(ps)}))"
    b=x(r.randint(1,4))
    if r.random()<.35: b=f"(loop [i 0 s {x(1)}] (if (>= i {r.choice([1,3,9])}) s (recur (inc i) (+ (* s 3) (bit-xor i {x(2)})))))"
    if r.random()<.2: b=f"(let [w (vector-assoc! {ps[0]} {r.randint(0,9)} {x(1)})] (+ (vector-at w {r.randint(0,9)}) {b}))"
    sg=" ".join([p+" :vector-i64" for p in ps]+[p+" :i64" for p in xs]); lit=lambda:"["+" ".join(str(r.randint(-9,99)) for _ in range(10))+"]"
    return f"(defn- {n} [{sg}] :i64 {b})",f"({n} {' '.join([lit() for _ in ps]+[str(r.randint(-9,99)) for _ in xs])})"
def strf(r,n):
    b=[f"(+ (* h 31) (string-code-point-at s i))",f"(bit-xor h (string-code-point-at t (rem i (string-length t))))"]
    return f"(defn- {n} [s :string t :string k :i64] :i64 (loop [i 0 h k] (if (>= i (string-length s)) (+ h (string-length t)) (recur (inc i) {r.choice(b)}))))",f'({n} "abc{r.randint(0,999)}" "xyz" {r.randint(0,99)})'
def prog(seed):
    r=random.Random(f"mix:{seed}"); D=[]; C=[]
    D.append(["(defn- lone [x :i64] :i64 (+ x 1))","(defn- lp [x :i64] :i64 (loop [i 0 a x] (if (>= i 5) a (recur (inc i) (bit-xor (* a 3) i)))))"])
    for j in range(r.randint(3,8)):
        q=r.random(); p=f"m{j}x"
        if q<.5:
            t=t2f.prog(r.randrange(10**9),r.choice(["mix","press","vec","params","oneblock","labels"])).strip().split("\n"); names=[re.match(r"\(defn-? (\S+)",l).group(1) for l in t]
            for a in names: t=[re.sub(r"(?<![\w-])"+a+r"(?![\w-])",p+a,l) for l in t]
            t[-1]=t[-1].replace("(defn ","(defn- "); D.append(t); C.append(f"({p}main)")
        elif q<.92:
            z=[vecf(r,f"{p}{i}",["lone","lp"]) for i in range(r.randint(1,6))]; D+=[[a] for a,_ in z]; C+=[c for _,c in z]
        else: a,c=strf(r,p); D.append([a]); C.append(c)
    L=[l for d in D for l in d]; r.shuffle(L); o="0"
    if r.random()<.5: L=[l for d in D for l in d]
    for c in C: o=f"(bit-xor (* {o} 31) {c})"
    return "\n".join(L)+f"\n(defn main [] :i64 {o})\n"
if __name__=="__main__":
    import sys; print(prog(int(sys.argv[1])))
