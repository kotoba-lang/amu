#!/usr/bin/env python3
"""Random programs in which a value made in a function or a loop leaves it in some way (KOTOBA-1071).

Type-directed. Every non-number value is read again after more memory was used, so memory that was given back too early
changes the result. gen(seed) -> source. The same seed always gives the same program.
"""
import random

T = {  # type name -> source type
    'i': ':i64', 'p': ':i64', 'L': ':i64', 'pp': ':i64', 's': ':string', 'v': ':vector-i64', 'vp': ':vector-i64',
    'R': '[:ref :t/R0]', 'oi': '[:option :i64]', 'op': '[:option :i64]', 'os': '[:option :string]',
    'rs': '[:result :string :i64]', 'mi': '[:map :i64 :i64]', 'ms': '[:map :string :string]', 'si': '[:set :i64]',
    'ls': '[:list :string]', 'lR': '[:list [:ref :t/R0]]', 'b': ':bytes', 'k': ':keyword', 'd': ':document', 'f': ':f64',
    'fn': '[:fn [[:i64] :i64]]', 'bo': ':bool',
}
HANDLES = ['p', 'L', 'pp']                       # memory behind a value typed :i64
VALUES = [t for t in T if t not in ('i', 'bo')]
# helpers that read a whole value; each is itself a function the pass looks at
PRE = '''(ns t (:export [main]))
(defrecord R0 [a :i64 b :string c :vector-i64 h :i64])
(defprotocol Obs (obs [this k]))
(extend-type R0 Obs (obs [this k] (+ (* k (:a this)) (+ (string-length (:b this)) (vector-at (:c this) 0)))))
(defhandler cell [:state :i64] (get [s] (resume s s)) (put [s v] (resume v v)))
(defn- m [x :i64] :i64 (bit-and x 1048575))
(defn- hs [s :string] :i64 (loop [i 0 a 7] (if (>= i (string-length s)) a (recur (+ i 1) (m (+ (* a 31) (string-code-point-at s i)))))))
(defn- hv [v :vector-i64] :i64 (loop [i 0 a 3] (if (>= i (vector-count v)) a (recur (+ i 1) (m (+ (* a 33) (vector-at v i)))))))
(defn- hp [p :i64] :i64 (m (+ (* 17 (pair-first p)) (pair-second p))))
(defn- hL [p :i64] :i64 (loop [p p a 5] (if (= p 0) a (recur (pair-second p) (m (+ (* a 29) (pair-first p)))))))
(defn- hpp [p :i64] :i64 (m (+ (* 3 (hp (pair-first p))) (hp (pair-second p)))))
(defn- hvp [v :vector-i64] :i64 (loop [i 0 a 3] (if (>= i (vector-count v)) a (recur (+ i 1) (m (+ (* a 33) (hp (vector-at v i))))))))
(defn- hR [r [:ref :t/R0]] :i64 (m (+ (:a r) (+ (* 3 (hs (:b r))) (+ (* 5 (hv (:c r))) (* 7 (hp (:h r))))))))
(defn- hls [l [:list :string]] :i64 (loop [i 0 a 3] (if (>= i (count l)) a (recur (+ i 1) (m (+ (* a 33) (hs (nth l i))))))))
(defn- hlR [l [:list [:ref :t/R0]]] :i64 (loop [i 0 a 3] (if (>= i (count l)) a (recur (+ i 1) (m (+ (* a 33) (hR (nth l i))))))))
(defn- hb [b :bytes] :i64 (loop [i 0 a 3] (if (>= i (bytes-count b)) a (recur (+ i 1) (m (+ (* a 33) (bytes-at b i)))))))
(defn- hli [l [:list :i64]] :i64 (loop [i 0 a 3] (if (>= i (count l)) a (recur (+ i 1) (m (+ (* a 33) (nth l i)))))))
(defn- hmi [q [:map :i64 :i64]] :i64 (m (+ (* 3 (hli (keys q))) (hli (vals q)))))
(defn- hms [q [:map :string :string]] :i64 (m (+ (* 3 (hls (keys q))) (hls (vals q)))))
(defn- hsi [q [:set :i64]] :i64 (loop [i 0 a 3] (if (>= i (typed-set-count [:set :i64] q)) a (recur (+ i 1) (m (+ (* a 33) (typed-set-nth [:set :i64] q i)))))))
(defn- churn [n :i64] :i64 (let [s (string-concat "zz" "yy") p (pair 7777 (pair 8888 9999)) v (vector-conj [n 6666] 5555) w (vector-alloc 3)]
  (+ (string-length s) (+ (pair-first p) (+ (vector-at v 1) (vector-at w 2))))))
(defn- thrower [n :i64] :i64 (if (= (bit-and n 3) 1) (throw (pair n (+ n 1))) (pair (+ n 2) n)))
'''


class G:
    def __init__(self, seed):
        self.r = random.Random(seed)
        self.n = 0
        self.funs = []      # (name, param types, result type, impure)
        self.features = set()
        self.quiet = 0      # > 0: no writes into memory that is visible outside (body of an explicit arena-scope)
        self.budget = 0

    def nm(self, p='x'):
        self.n += 1
        return f'{p}{self.n}'

    def use(self, f):
        self.features.add(f)

    def var(self, t, env):
        c = [n for n, ty in env if ty == t]
        return self.r.choice(c) if c else None

    # ---- a number that says what is in the value e of type t
    def obs(self, t, e):
        h = {'p': 'hp', 'L': 'hL', 'pp': 'hpp', 's': 'hs', 'v': 'hv', 'vp': 'hvp', 'R': 'hR', 'ls': 'hls', 'lR': 'hlR', 'b': 'hb',
             'mi': 'hmi', 'ms': 'hms', 'si': 'hsi'}
        if t == 'i': return e
        if t == 'bo': return f'(if {e} 1 0)'
        if t in h: return f'({h[t]} {e})'
        x = self.nm('o')
        if t == 'oi': return f'(option-match [:option :i64] {e} 5 {x} {x})'
        if t == 'op': return f'(option-match [:option :i64] {e} 5 {x} (hp {x}))'
        if t == 'os': return f'(option-match [:option :string] {e} 5 {x} (hs {x}))'
        if t == 'rs': return f'(result-match-of [:result :string :i64] {e} {x} (hs {x}) {x}e (+ {x}e 1))'
        if t == 'k': return f'(hs (keyword-name {e}))'
        if t == 'd': return f'(hs (document-print {e}))'
        if t == 'f': return f'(f64-to-bits {e})'
        if t == 'fn': return f'({self.nmlet(e)})' if False else f'(invoke {e} 3)'
        raise KeyError(t)

    def num(self): return str(self.r.randint(0, 99))

    def cond(self, d, env):
        r = self.r
        if d > 0 and r.random() < .3:
            return f'({r.choice(["and", "or"])} {self.cond(d-1, env)} {self.cond(0, env)})'
        a = self.var('i', env) or self.num()
        k = r.randint(0, 3)
        if k == 0: return f'(= (bit-and {a} {r.choice([1, 3])}) {r.randint(0, 1)})'
        if k == 1: return f'({r.choice(["<", ">=", "not="])} {a} {self.num()})'
        if k == 2 and d > 0: return f'(not {self.cond(0, env)})'
        return f'(> (bit-and {self.gen("i", max(0, d-1), env)} 7) 3)'

    def gen(self, t, d, env):
        r = self.r
        self.budget -= 1
        if self.budget < 0: d = 0
        v = self.var(t, env)
        if v and (d <= 0 or r.random() < .22): return v
        if d > 0 and r.random() < .62:
            c = r.random()
            if c < .24: return self.let(t, d, env)
            if c < .40: return self.iff(t, d, env)
            if c < .66: return self.loop(t, d, env)
            if c < .80:
                x = self.call(t, d, env)
                if x: return x
            if c < .84: return self.do(t, d, env)
            if c < .90: return self.match(t, d, env)
            if c < .93: return self.atom(t, d, env)
            if c < .96 and t != 'fn':
                self.use('try'); x = self.nm('e')
                return f'(let [{x}n {self.gen("i", d-1, env)} {x}p (try (thrower {x}n) (catch :i64 {x} (pair (pair-second {x}) 4)))] {self.gen(t, d-1, env + [(x+"p", "p")])})'
            if t in ('i',) and c < .98 and not self.quiet:
                self.use('arena-scope'); self.quiet += 1
                e = self.gen('i', d-1, env); self.quiet -= 1
                return f'(arena-scope {e})'
        return self.make(t, max(d, 0), env)

    def bind(self, d, env, k):
        out = []
        for _ in range(k):
            t = self.r.choice(VALUES + HANDLES * 3 + ['i'] * 4)
            x = self.nm()
            e = self.gen(t, d-1, env)
            if t == 'fn' and not e.startswith('(fn'):   # a closure bound by let has to be a literal here
                t, e = 'p', self.make('p', 0, env)
            out.append(f'{x} {e}'); env = env + [(x, t)]
        return out, env

    def let(self, t, d, env):
        b, e2 = self.bind(d, env, self.r.randint(1, 3))
        return f'(let [{" ".join(b)}] {self.gen(t, d-1, e2)})'

    def iff(self, t, d, env):
        r = self.r
        if t == 'fn': return self.make(t, d, env)
        if r.random() < .65:
            return f'(if {self.cond(1, env)} {self.gen(t, d-1, env)} {self.gen(t, d-1, env)})'
        self.use('cond')
        return '(cond ' + ' '.join(f'{self.cond(1, env)} {self.gen(t, d-1, env)}' for _ in range(r.randint(1, 3))) + f' :else {self.gen(t, d-1, env)})'

    def loop(self, t, d, env):
        r = self.r
        if t == 'fn': return self.make(t, d, env)
        i = self.nm('i'); lim = r.randint(1, 5)
        cts = [r.choice(['i', 'i', 'i', t if t != 'bo' else 'i'] + HANDLES + [q for q in VALUES if q != 'fn'][:12]) for _ in range(r.randint(0, 3))]
        if r.random() < .5: cts = ['i' if q not in HANDLES or r.random() < .7 else q for q in cts]   # often: only numbers are carried
        cs = [(self.nm('c'), q) for q in cts]
        init = ' '.join(f'{n} {self.gen(q, d-2, env)}' for n, q in cs)
        e2 = env + [(i, 'i')] + cs
        self.use('loop')

        def rec(env3):
            return f'(recur (+ {i} 1)' + ''.join(' ' + self.gen(q, d-2, env3) for _, q in cs) + ')'

        def step(k):
            if k > 0 and r.random() < .35:
                self.use('several recur')
                return f'(if {self.cond(1, e2)} {step(k-1)} {step(k-1)})'
            if k > 0 and r.random() < .5:
                b, e3 = self.bind(d-1, e2, r.randint(1, 2))
                if r.random() < .4:      # an exit in the middle, with values made in this pass
                    self.use('early exit')
                    return f'(let [{" ".join(b)}] (if {self.cond(0, e3)} {self.gen(t, d-2, e3)} {rec(e3)}))'
                return f'(let [{" ".join(b)}] {rec(e3)})'
            return rec(e2)
        return f'(loop [{i} 0 {init}] (if (>= {i} {lim}) {self.gen(t, d-1, e2)} {step(2)}))'

    def call(self, t, d, env):
        fs = [f for f in self.funs if f[2] == t and not (self.quiet and f[3])]
        if not fs: return None
        n, ps, _, _ = self.r.choice(fs)
        self.use('call')
        return f'({n}' + ''.join(' ' + self.gen(p, d-2, env) for p in ps) + ')'

    def do(self, t, d, env):
        r = self.r; self.use('do'); k = r.randint(0, 3)
        if not self.quiet:
            v = self.var('v', env)
            if v and k == 0:
                self.use('vector-assoc!')
                return f'(do (vector-assoc! {v} 1 {self.gen("i", d-2, env)}) {self.gen(t, d-1, env)})'
            v = self.var('vp', env)
            if v and k <= 2:
                self.use('vector-assoc! handle')
                return f'(do (vector-assoc! {v} {r.randint(0, 1)} {self.gen("p", d-2, env)}) {self.gen(t, d-1, env)})'
        x = r.choice(['s', 'v', 'p'])
        return f'(do {self.gen(x, d-1, env)} {self.gen(t, d-1, env)})'

    def match(self, t, d, env):
        r = self.r
        if t == 'fn': return self.make(t, d, env)
        q = r.choice(['oi', 'op', 'os', 'rs', 'or']); x = self.nm('q'); self.use('match')
        if q == 'rs':
            return (f'(result-match-of [:result :string :i64] {self.gen("rs", d-1, env)} {x} {self.gen(t, d-1, env + [(x, "s")])} '
                    f'{x}e {self.gen(t, d-1, env + [(x+"e", "i")])})')
        if q == 'or' and t in ('p', 'L', 'pp', 'i'):
            return f'(option-or (option-some-of [:option :i64] {self.gen(t, d-1, env)}) {self.gen(t, d-2, env)})'
        if q == 'or': q = 'op'
        return f'(option-match {T[q]} {self.gen(q, d-1, env)} {self.gen(t, d-1, env)} {x} {self.gen(t, d-1, env + [(x, {"oi": "i", "op": "p", "os": "s"}[q])])})'

    def atom(self, t, d, env):
        if self.quiet or t == 'fn': return self.make(t, d, env)
        r = self.r; a = self.nm('a'); q = r.choice(['i', 'p', 's', 'v', 'L']); w = self.nm()
        if r.random() < .35:
            self.use('handler'); q = r.choice(['p', 'i'])
            return (f'(let [{w} (handle (do (perform :state/put {self.gen(q, d-1, env)}) (perform :state/get)) (with cell 0))] '
                    f'{self.gen(t, d-1, env + [(w, q)])})')
        self.use('atom')
        return (f'(let [{a} (atom {self.gen(q, d-1, env)}) {w}z (reset! {a} {self.gen(q, d-1, env)}) {w}y (string-concat "at" "om") {w} (deref {a})] '
                f'{self.gen(t, d-1, env + [(w, q)])})')

    # ---- a new value of type t
    def make(self, t, d, env):
        r = self.r
        g = lambda ty: self.gen(ty, d-1, env)
        k = r.random()
        if t == 'bo': return self.cond(d, env)
        if t == 'i':
            if d <= 0: return self.var('i', env) if k < .6 and self.var('i', env) else self.num()
            if k < .30: return f'(m ({r.choice(["+", "-", "*", "bit-xor"])} {g("i")} {g("i")}))'
            if k < .36: return f'(churn {g("i")})'
            if k < .40:
                self.use('protocol'); return f'(obs {g("R")} {self.num()})'
            if k < .46:
                self.use('reduce'); a, x = self.nm('a'), self.nm('x')
                return f'(reduce (fn [{a} {x}] (m (+ (* 3 {a}) {self.gen("i", d-2, [(a, "i"), (x, "i")])}))) {self.num()} {g("v")})'
            if k < .50: return self.obs('bo', self.cond(1, env))
            q = r.choice(VALUES)
            if q == 'fn':
                self.use('fn value'); return f'(ap {g("fn")} {g("i")})'
            return self.obs(q, g(q))
        if t == 'p':
            q = self.var('vp', env)
            if q and k < .25: return f'(vector-at {q} {r.randint(0, 1)})'
            if d > 0 and k < .4: return f'(pair-{r.choice(["first", "second"])} {g("pp")})'
            if d > 0 and k < .5: return f'(:h {g("R")})'
            return f'(pair {g("i")} {g("i")})'
        if t == 'L':
            if d <= 0 or k < .2: return f'(pair {self.num()} 0)'
            if k < .5:
                i, a = self.nm('i'), self.nm('l')
                self.use('list loop')
                return f'(loop [{i} 0 {a} 0] (if (= {i} {r.randint(1, 6)}) {a} (recur (+ {i} 1) (pair (+ {i} {self.num()}) {a}))))'
            return f'(pair {g("i")} {g("L")})'
        if t == 'pp': return f'(pair {g("p")} {g("p")})'
        if t == 's':
            if d <= 0: return '"' + ''.join(r.choice('abcdefgh') for _ in range(r.randint(1, 5))) + '"'
            if k < .5: return f'(string-concat {g("s")} {g("s")})'
            if k < .7: return f'(string-from-i64 {g("i")})'
            if k < .85: return f'(string-substring (string-concat {g("s")} "xyzuvw") 1 {r.randint(2, 6)})'
            if k < .92: return f'(string-from-utf8 {self.make("b", 0, env)})'
            return f'(:b {g("R")})'
        if t == 'v':
            if d <= 0 or k < .2: return f'[{self.num()} {self.num()} {self.num()}]'
            if k < .45: return f'(vector-conj {g("v")} {g("i")})'
            if k < .6: return f'(vector-assoc {g("v")} 1 {g("i")})'
            if k < .7:
                x = self.nm(); self.use('vector-alloc')
                return f'(let [{x} (vector-alloc {r.randint(2, 9)})] (vector-assoc! {x} 1 {g("i")}))'
            if k < .8:
                x = self.nm('x'); self.use('map')
                return f'(map (fn [{x}] (m (+ {x} {self.gen("i", d-2, [(x, "i")])}))) {g("v")})'
            if k < .85:
                self.use('filter'); x = self.nm('x')
                return f'(vector-conj (vector-conj (filter (fn [{x}] (> {x} 40)) {g("v")}) 1) 2)'
            if k < .92: return f'(vector-drop (vector-conj {g("v")} 4) 1)'
            return f'(:c {g("R")})'
        if t == 'vp':
            if d > 0 and k < .4: return f'(vector-conj {g("vp")} {g("p")})'
            if d > 0 and k < .6: return f'(vector-assoc {g("vp")} 1 {g("p")})'
            return f'[{g("p")} {g("p")}]'
        if t == 'R':
            if d > 0 and k < .15: return f'(assoc {g("R")} :b {g("s")})'
            if d > 0 and k < .3: return f'(assoc {g("R")} :h {g("p")})'
            return f'(->R0 {g("i")} {g("s")} {g("v")} {g("p")})'
        if t in ('oi', 'op', 'os'):
            if k < .15: return f'(option-none-of {T[t]})'
            if t == 'oi' and d > 0 and k < .35: return f'(typed-map-get [:map :i64 :i64] {g("mi")} {self.num()})'
            if t == 'os' and d > 0 and k < .35: return f'(get {g("ms")} "ka")'
            return f'(option-some-of {T[t]} {g({"oi": "i", "op": "p", "os": "s"}[t])})'
        if t == 'rs':
            return f'(result-ok-of {T[t]} {g("s")})' if k < .7 else f'(result-err-of {T[t]} {g("i")})'
        if t == 'mi':
            if d > 0 and k < .5: return f'(typed-map-assoc {T[t]} {g("mi")} {g("i")} {g("i")})'
            a = r.sample(range(100), 2); return f'(typed-map-new {T[t]} {a[0]} {g("i")} {a[1]} {g("i")})'
        if t == 'ms':
            if d > 0 and k < .5: return f'(typed-map-assoc {T[t]} {g("ms")} {g("s")} {g("s")})'
            return f'(typed-map-new {T[t]} "ka" {g("s")} "kb" {g("s")})'
        if t == 'si':
            if d > 0 and k < .5: return f'(typed-set-conj {T[t]} {g("si")} {g("i")})'
            return f'(typed-set-new {T[t]} {g("i")} 101)'
        if t == 'ls':
            if d > 0 and k < .4: return f'(typed-list-conj {T[t]} {g("ls")} {g("s")})'
            return f'(typed-list-new {T[t]} {g("s")} {g("s")})'
        if t == 'lR':
            if d > 0 and k < .4: return f'(typed-list-conj {T[t]} {g("lR")} {g("R")})'
            return f'(typed-list-new {T[t]} {g("R")})'
        if t == 'b':
            q = f'(bytes-from-vector-i64 [{r.randint(65, 90)} {r.randint(65, 90)} {r.randint(65, 90)}])'
            if d > 0 and k < .4: return f'(bytes-concat {g("b")} {q})'
            if d > 0 and k < .5: return f'(bytes-slice (bytes-concat {g("b")} {q}) 1 3)'
            return q
        if t == 'k':
            if self.quiet == 0 and k < .4:
                self.use('keyword-from-string'); return f'(keyword-from-string {self.make("s", 0, env)})'
            return ':' + r.choice(['alpha', 'beta', 'gamma'])
        if t == 'd':
            self.use('document')
            return f'(document-string {g("s")})' if k < .5 else f'(document-i64 {g("i")})'
        if t == 'f': return f'(f64-from-bits (+ 4607182418800017408 (bit-and {g("i")} 1023)))' if k < .6 or d <= 0 else f'(f64-add {g("f")} {g("f")})'
        if t == 'fn':
            fs = [f for f in self.funs if f[1] == ['i'] and f[2] == 'i' and not (self.quiet and f[3])]
            if fs and k < .4:
                self.use('fn-ref'); return f'(fn-ref {r.choice(fs)[0]})'
            x = self.nm('x'); cap = [(n, q) for n, q in env if q in ('i', 'p', 'L', 's', 'v')][-3:]
            self.use('closure')
            return f'(fn [{x}] {self.gen("i", d-1, [(x, "i")] + cap)})'
        raise KeyError(t)


def gen(seed):
    g = G(seed); r = g.r
    out = [PRE, '(defn- ap [f [:fn [[:i64] :i64]] x :i64] :i64 (m (invoke f x)))']
    for _ in range(r.randint(2, 6)):
        ps = [r.choice(['i', 'i', 'i', 'p', 'L', 's', 'v', 'vp', 'R', 'op', 'pp', 'mi', 'ls']) for _ in range(r.randint(0, 3))]
        rt = r.choice(['i'] * 6 + HANDLES * 3 + ['s', 'v', 'vp', 'R', 'op', 'os', 'bo', 'f', 'lR', 'ms', 'rs'])
        env = [(g.nm('p'), p) for p in ps]
        n = g.nm('f'); g.budget = r.choice([25, 45, 70])
        g.quiet = 0
        body = g.gen(rt, r.randint(2, 5), env)
        sig = ' '.join(f'{a} {T[b]}' for a, b in env)
        if r.random() < .12 and rt != 'fn':       # bounded recursion that is not a loop
            g.use('recursion'); dn = g.nm('n')
            out.append(f'(defn- {n} [{dn} :i64 {sig}] {T[rt]} (if (<= {dn} 0) {body} (let [z{dn} (string-concat "r" "s")] ({n} (- {dn} (string-length z{dn})) {" ".join(a for a, _ in env)}))))')
            w = g.nm('f'); out.append(f'(defn- {w} [{sig}] {T[rt]} ({n} {r.randint(1, 30)} {" ".join(a for a, _ in env)}))'); n = w
        else:
            out.append(f'(defn- {n} [{sig}] {T[rt]} {body})')
        g.funs.append((n, ps, rt, 'vp' in ps or 'v' in ps or 'handle' in body))
    # main: make values, use memory, read the values
    b, env = [], []
    g.budget = 60
    g.quiet = 0
    for n, ps, rt, _ in g.funs * 2:
        x = g.nm('y')
        b.append(f'{x} ({n}' + ''.join(' ' + g.gen(p, 1, env) for p in ps) + ')'); env.append((x, rt))
        if r.random() < .5: b.append(f'{g.nm("z")} (churn {g.num()})')
    k = r.randint(1, 3)
    b2, env = g.bind(4, env, k); b += b2
    acc = '1'
    for x, q in env: acc = f'(m (+ (* 7 {acc}) {g.obs(q, x)}))'
    out.append(f'(defn main [] :i64 (let [{" ".join(b)}] {acc}))')
    return '\n'.join(out) + '\n', g.features



# ---- mode hide: a pair handle that is turned into a plain number and back, then read after more memory was used
HIDE = {
    'add': '(+ (- {p} 3) 3)', 'xor': '(bit-xor (bit-xor {p} 5) 5)', 'mul': '(quot (* {p} 3) 3)', 'shift': '(u64-shift-right (i64-shift-left {p} 3) 3)',
    'not': '(bit-not (bit-not {p}))', 'neg': '(- 0 (- 0 {p}))', 'digits': '(digits (string-from-i64 {p}))', 'same': '(same {p})', 'bisect': '(bisect {p})',
    'alloc': '(vector-count (vector-alloc {p}))', 'at': '(vector-at tab {p})', 'assoc': '(where (vector-assoc tab {p} 999) 999)',
    'assoc!': '(where (vector-assoc! (vector-assoc tab 0 0) {p} 999) 999)', 'drop': '(- 200 (vector-count (vector-drop tab {p})))',
    'substring': '(string-length (string-substring big 0 {p}))', 'code-point': '(- (string-code-point-at abc {p}) 40)',
    'bytes-at': '(bytes-at (bytes-from-vector-i64 tab) {p})', 'bytes': '(bytes-at (bytes-from-vector-i64 (box {p})) 0)', 'slice': '(bytes-count (bytes-slice (bytes-from-vector-i64 tab) 0 {p}))',
    'utf8': '(string-code-point-at (string-from-utf8 (bytes-from-vector-i64 (box {p}))) 0)', 'identity': '(idn {p})', 'pick': '(pick 1 {p})', 'case': '(which {p})',
    'box': '(vector-at (box {p}) 0)', 'pairbox': '(pair-first (pair {p} 1))', 'conj': '(vector-at (vector-conj (vector-conj [] 1) {p}) 1)', 'reduce': '(reduce (fn [a x] (+ a x)) 0 (box {p}))',
    'map': '(vector-at (map (fn [x] (+ x 0)) (box {p})) 0)', 'option': '(option-value-of [:option :i64] (option-some-of [:option :i64] {p}) 0)',
    'dict': '(option-value-of [:option :i64] (typed-map-get [:map :i64 :i64] (typed-map-new [:map :i64 :i64] 1 {p}) 1) 0)', 'dictkey': '(nth (keys (typed-map-new [:map :i64 :i64] {p} 1)) 0)',
    'set': '(typed-set-nth [:set :i64] (typed-set-new [:set :i64] {p}) 0)', 'f64': '(f64-to-bits (f64-from-bits {p}))', 'record': '(:n (->Bx "a" {p}))', 'fset': '(f64-to-bits (f64-neg (f64-neg (f64-from-bits {p}))))',
    'pop': '(vector-at (pop (vector-conj (box {p}) 4)) 0)', 'peek': '(peek (vector-conj [1] {p}))', 'nthd': '(nth (box {p}) 0 7)', 'tail': '(selftail {p} 3)', 'cond': '(if (> n 1000) 0 {p})',
    'atom': '(let [q (atom 0) z (reset! q {p})] (deref q))', 'variant': '(result-value-of [:result :i64 :string] (result-ok-of [:result :i64 :string] {p}) 0)',
}
HPRE = """(ns t (:export [main]))
(defrecord Bx [s :string n :i64])
(defn- digits [s :string] :i64 (loop [i 0 a 0] (if (= i (string-length s)) a (recur (+ i 1) (+ (* a 10) (- (string-code-point-at s i) 48))))))
(defn- same [h :i64] :i64 (loop [i 0] (if (= i h) i (recur (+ i 1)))))
(defn- bisect [h :i64] :i64 (loop [lo 0 hi 4096] (if (>= (+ lo 1) hi) lo (let [md (quot (+ lo hi) 2)] (if (< h md) (recur lo md) (recur md hi))))))
(defn- where [v :vector-i64 x :i64] :i64 (loop [i 0] (cond (= i (vector-count v)) -1 (= (vector-at v i) x) i :else (recur (+ i 1)))))
(defn- box [x :i64] :vector-i64 [x])
(defn- idn [x :i64] :i64 x)
(defn- pick [c :i64 x :i64] :i64 (let [s (string-concat "a" "b")] (if (= c (string-length s)) c x)))
(defn- which [x :i64] :i64 (case x 0 0 1 1 2 2 3 3 4 4 5 5 6 6 7 7 8 8 9 9 10 10 (+ x 0)))
(defn- selftail [x :i64 k :i64] :i64 (if (= k 0) x (selftail x (- k 1))))
(defn- noise [n :i64] :i64 (let [v [n n] p (pair 500 600)] (+ (vector-count v) (pair-first p))))
(defn- idtab [n :i64] :vector-i64 (loop [i 0 v (vector-alloc n)] (if (= i n) v (recur (+ i 1) (vector-assoc! v i i)))))
(defn- idstr [n :i64] :string (loop [i 0 s "("] (if (= i n) s (recur (+ i 1) (string-concat s (string-from-utf8 (bytes-from-vector-i64 [(+ i 41)])))))))
"""


def gen_hide(seed):
    r = random.Random(seed); names = list(HIDE); ks = [names[seed % len(names)]] + ([r.choice(names)] if r.random() < .4 else [])
    p = '(pair n (+ n 7))' if r.random() < .8 else '(pair-second (pair 1 (pair n (+ n 7))))'
    e = p
    for k in ks: e = HIDE[k].replace('{p}', e)
    form = r.randint(0, 5)
    # places where the value leaves: a function result, a loop result, a carried value, an arm, a value stored in older memory
    if form == 0: body = e
    elif form == 1: body = f'(loop [i 0] (if (>= i 2) {e} (recur (+ i 1))))'
    elif form == 2: body = f'(loop [i 0 h 0] (if (>= i 2) h (let [z (string-concat "q" "r")] (recur (+ i 1) {e}))))'
    elif form == 3: body = f'(if (< n 0) 0 (let [z (string-concat "q" "r") h {e}] h))'
    elif form == 4: body = f'(let [o [0 0] z (vector-assoc! o 1 {e})] (vector-at o 1))'
    else: body = f'(if (> n 0) (loop [i 0] (if (>= i 2) {e} (recur (+ i 1)))) 0)'
    small = 'idtab' if any(k in ('at', 'assoc', 'assoc!', 'drop', 'bytes-at', 'slice') for k in ks) else ''
    a = ['n']; use = lambda q: f'(save {q}' + ''.join(' ' + x for x in a[1:]) + ')'
    sig = 'n :i64'; pre = ''
    if small: a.append('tab'); sig += ' tab :vector-i64'; pre += 'tab (idtab 200) '
    if 'substring' in ks: a.append('big'); sig += ' big :string'; pre += 'big (idstr 80) '
    if 'code-point' in ks: a.append('abc'); sig += ' abc :string'; pre += 'abc (idstr 80) '
    x, y = r.sample(range(1, 60), 2)
    n1 = ' z1 (noise 3)' if r.random() < .5 else ''
    return (HPRE + f'(defn- save [{sig}] :i64 {body})\n(defn main [] :i64 (let [{pre}h {use(x)}{n1} k {use(y)} z2 (noise 4)] '
            f'(+ (* 1000000 (+ (* 100 (pair-first h)) (pair-second h))) (+ (* 100 (pair-first k)) (pair-second k)))))\n'), {'hide:' + k for k in ks} | {f'form{form}'}


# ---- mode depth: how many scopes are open at once
def gen_depth(seed):
    r = random.Random(seed); n = r.choice([3, 30, 70, 130, 260, 400]); order = r.choice(['up', 'down', 'blocks', 'random']); f = set([order])
    fs = []
    for i in range(n):
        nx = '7' if i == 0 else f'(f{i-1} n)'
        q = r.random()
        if q < .5: b = f'(+ (string-length (string-concat "a" "bc")) {nx})'
        elif q < .7: b = f'(let [v [n 2 3]] (+ (vector-count v) {nx}))'
        elif q < .85: b = f'(loop [i 0 a 0] (if (= i 1) a (let [s (string-concat "a" "b")] (recur (+ i 1) (+ (string-length s) {nx})))))'
        else: b = nx
        fs.append(f'(defn- f{i} [n :i64] :i64 {b})')
    if order == 'down': fs = fs[::-1] if n < 250 else [x for k in range(n // 50, -1, -1) for x in fs[k*50:(k+1)*50]]
    elif order == 'blocks': fs = [x for k in range(n // 20, -1, -1) for x in fs[k*20:(k+1)*20]]
    elif order == 'random': r.shuffle(fs)
    top = f'f{n-1}'; x = r.choice([0, 5, 200, 256]); how = r.choice(['call', 'value', 'closure', 'reduce', 'param', 'try'])
    if x: f.add('explicit'); f.add(how)
    call = {'call': f'({top} 1)', 'value': f'(invoke (fn-ref {top}) 1)', 'closure': '(invoke g 1)', 'param': '(invoke g 1)', 'try': f'(try (if (= n 0) ({top} 1) (throw 4)) (catch :i64 e e))',
            'reduce': f'(reduce (fn [a b] (+ a ({top} b))) 0 [1 2])'}[how]
    g = how in ('closure', 'param'); s = ' g [:fn [[:i64] :i64]]' if g else ''
    dp = f'(defn- dp [n :i64{s}] :i64 (if (= n 0) {call} (arena-scope (dp (- n 1){" g" if g else ""}))))'
    arg = {'closure': f' (fn [q] ({top} q))', 'param': f' (fn-ref {top})'}.get(how, '')
    rec = r.random() < .4
    if r.random() < .25:     # a self tail call that leaves a loop
        f.add('self call out of a loop')
        fs.append('(defn- st [n :i64] :i64 (if (= n 0) (string-length (string-concat "a" "b")) (loop [i 0] (if (= i 2) (st (- n 1)) (let [s (string-concat "a" "b")] (recur (+ i (string-length s))))))))')
        dp += '\n(defn- sm [] :i64 (st 400))'
    out = ['(ns t (:export [main]))'] + fs + [dp]
    if rec: f.add('recursion'); out.append(f'(defn- rr [n :i64] :i64 (if (= n 0) 0 (+ ({top} n) (rr (- n 1)))))')
    out.append(f'(defn main [] :i64 (+ (dp {x}{arg}) {"(rr 3)" if rec else "(sm)" if "self call out of a loop" in f else "0"}))')
    return '\n'.join(out) + '\n', f


# ---- mode carry: handles in the carried values of a loop, in outer locals and in older vectors
CPRE = """(ns t (:export [main]))
(defn- mk [a :i64 b :i64] :i64 (pair a b))
(defn- keep [h :i64] :i64 h)
(defn- sum [h :i64] :i64 (+ (* 3 (pair-first h)) (pair-second h)))
(defn- small [x :i64] :i64 (bit-and x 65535))
(defn- noise [n :i64] :i64 (let [v [n n] p (pair 500 600)] (+ (vector-count v) (pair-first p))))
"""


def gen_carry(seed):
    r = random.Random(seed); f = set(); k = [0]

    def nm(p): k[0] += 1; return f'{p}{k[0]}'

    def num(I, H, d=2):
        c = r.random()
        if H and c < .45: return f'({r.choice(["pair-first", "pair-second", "sum"])} {r.choice(H)})'
        if d and c < .8: return f'({r.choice(["+", "-", "bit-xor"])} {num(I, H, d-1)} {num(I, H, d-1)})'
        return r.choice(I) if I and c < .95 else str(r.randint(1, 99))

    def han(I, H, d=2):
        c = r.random(); new = f'(pair (small {num(I, H, 1)}) (small {num(I, H, 1)}))'
        if d == 0 or not H: return r.choice(H) if H and c < .5 else new
        if c < .30: return new
        if c < .50: f.add('moved'); return r.choice(H)
        if c < .60: f.add('call'); return f'(keep {han(I, H, d-1)})'
        if c < .70: f.add('call'); return f'(mk (small {num(I, H, 1)}) {r.randint(1, 99)})'
        if c < .80: f.add('arm'); return f'(if (= (bit-and {num(I, H, 0)} 1) 0) {han(I, H, d-1)} {han(I, H, d-1)})'
        if c < .88: f.add('box'); return f'(pair-first (pair {han(I, H, d-1)} 7))'
        if c < .94: f.add('let'); x = nm('w'); return f'(let [{x} {han(I, H, d-1)} {nm("z")} (noise 1)] {x})'
        return lp(I, H, d-1, 'h')

    def lp(I, H, d, want):
        f.add('loop'); i = nm('i'); cs = [(nm('c'), r.choice('hhi')) for _ in range(r.randint(1, 3))]
        init = ' '.join(f'{n} {han(I, H, 0) if q == "h" else num(I, H, 0)}' for n, q in cs)
        I2 = I + [i] + [n for n, q in cs if q == 'i']; H2 = H + [n for n, q in cs if q == 'h']

        def rec(I3, H3): return f'(recur (+ {i} 1) ' + ' '.join(han(I3, H3, d) if q == 'h' else f'(small {num(I3, H3)})' for n, q in cs) + ')'

        def step(q, I3, H3):
            c = r.random()
            if q and c < .5:
                a, b = nm('n'), nm('h'); z = r.choice([f'{nm("z")} (pair 700 800)', f'{nm("z")} (noise 2)', f'{nm("z")} (string-length (string-concat "ab" "cd"))'])
                bs = [z, f'{a} {num(I3, H3)}'] + ([f'{b} {han(I3, H3, 1)}'] if r.random() < .5 else []); H4 = H3 + ([b] if len(bs) == 3 else []); r.shuffle(bs[:2])
                return f'(let [{" ".join(bs)}] {step(q-1, I3 + [a], H4)})'
            if q and c < .75: f.add('several recur'); return f'(if (= (bit-and {num(I3, H3, 0)} 1) 0) {step(q-1, I3, H3)} {step(q-1, I3, H3)})'
            if q and c < .85 and V[0]: f.add('store'); return f'(do (vector-assoc! {V[0]} {r.randint(0, 1)} {han(I3, H3, 1)}) {step(q-1, I3, H3)})'
            return rec(I3, H3)
        end = han(I2, H2, 1) if want == 'h' else num(I2, H2)
        return f'(loop [{i} 0 {init}] (if (>= {i} {r.randint(1, 6)}) {end} {step(3, I2, H2)}))'
    V = [None]; out = [CPRE]; fs = []
    for j in range(r.randint(1, 3)):
        V[0] = 'v' if r.random() < .3 else None; want = r.choice('hii'); body = lp(['n'], ['p'], 2, want)
        if r.random() < .3: body = f'(let [{nm("z")} (noise 5) q {body}] q)'
        out.append(f'(defn- g{j} [n :i64 p :i64 v :vector-i64] :i64 {body})'); fs.append((f'g{j}', want))
    b = ['p (pair 3 4) v [p p]']; acc = '1'
    for n, w in fs * 2:
        x = nm('y'); b.append(f'{x} ({n} {r.randint(0, 9)} p v) {nm("z")} (noise 6)'); acc = f'(small (+ (* 7 {acc}) {"(sum " + x + ")" if w == "h" else x}))'
    acc = f'(+ (* 7 {acc}) (+ (sum (vector-at v 0)) (sum (vector-at v 1))))'
    out.append(f'(defn main [] :i64 (let [{" ".join(b)}] {acc}))')
    return '\n'.join(out) + '\n', f


def gen_nopair(seed):
    """The same programs without pair: then the pass takes every :i64 for a number."""
    s, f = gen(seed)
    s = s.replace('(pair-first ', '(pf ').replace('(pair-second ', '(ps ').replace('(pair ', '(mkn ')
    a, b = s.split('\n', 1)
    return a + '''
(defn- mkn [a :i64 b :i64] :i64 (bit-and (+ (* a 31) b) 1048575))
(defn- pf [x :i64] :i64 (quot x 31))
(defn- ps [x :i64] :i64 (quot x 37))
''' + b, f


MODES = {'nopair': gen_nopair, 'escape': gen, 'hide': gen_hide, 'depth': gen_depth, 'carry': gen_carry}

if __name__ == '__main__':
    import sys
    s, f = MODES[sys.argv[1]](int(sys.argv[2])); print(s); print(';;', sorted(f))
