"""Deep and wide documents: the time to read one must not multiply with each level of nested sets and maps, and the text
printed must be the one of the model below (sets and maps in the order of the canonical encoding, docs/adr/0430 has the
history). Every program reads two shuffled spellings of one document, prints them, reads the print again, and compares with
the expected text; it also reads a document that differs in one number. Answer 31, one bit for each comparison.
The first programs are fixed shapes, the rest random. The fuel and the time limit of systems.py stop a slow reader."""
import functools,random
from documents import q,val,key,txt
E=("e",[])
def enc(v):   # the canonical encoding, on a value whose sets and maps are in order
    t=v[0]; b=lambda s:str(len(s.encode())).encode()+b":"+s.encode()
    if t=="i": return b"i%d;"%v[1]
    if t=="s": return b"s"+b(v[1])
    if t in "ky": return t.encode()+b(v[1])
    if t=="n": return b"n"
    if t=="b": return b"bt" if v[1] else b"bf"
    if t=="m": return b"m%d:"%len(v[1])+b"".join((b"K"+b(a[1]) if a[0]=="k" else b"D"+enc(a))+enc(x) for a,x in v[1])
    return t.encode()+b"%d:"%len(v[1])+b"".join(map(enc,v[1]))
def order(v):
    t=v[0]
    if t in "vl": return (t,[order(x) for x in v[1]])
    if t=="e": return (t,sorted((order(x) for x in v[1]),key=enc))
    if t=="m":
        def c(x,y):
            a,b=(x[0][1].encode(),y[0][1].encode()) if x[0][0]==y[0][0]=="k" else (enc(x[0]),enc(y[0]))
            return (a>b)-(a<b)
        return (t,sorted(((order(a),order(b)) for a,b in v[1]),key=functools.cmp_to_key(c)))
    return v
def out(v):
    t=v[0]
    if t=="i": return str(v[1])
    if t=="s":
        return '"'+"".join({'"':'\\"',"\\":"\\\\","\n":"\\n","\t":"\\t","\r":"\\r","\b":"\\b","\f":"\\f"}.get(c) or ("\\u%04x"%ord(c) if ord(c)<32 else c) for c in v[1])+'"'
    if t in "ky": return v[1]
    if t=="n": return "nil"
    if t=="b": return "true" if v[1] else "false"
    if t=="m": return "{"+" ".join(out(a)+" "+out(b) for a,b in v[1])+"}"
    return {"v":"[","l":"(","e":"#{"}[t]+" ".join(map(out,v[1]))+{"v":"]","l":")","e":"}"}[t]
def rep(n,f,v=E):
    for _ in range(n): v=f(v)
    return v
I=lambda n:("i",n); S=lambda *a:("e",list(a)); V=lambda *a:("v",list(a)); M=lambda *a:("m",list(a))
def wide(seed,n,f): r=random.Random(seed); return ("e",[f(x) for x in r.sample(range(10**6),n)])
def numbers(n):
    r=random.Random(n); return ("e",[("e",[I(x) for x in r.sample(range(1000),10)]) for _ in range(n)])
SHAPES=[lambda:rep(18,lambda p:S(p,S(I(1)))), lambda:rep(30,lambda p:S(p,S(I(1)))), lambda:rep(200,lambda p:S(p,S(I(1)))),
 lambda:rep(30,lambda p:M((p,I(1)),(M((I(1),I(2))),I(2)))), lambda:rep(30,lambda p:M((S(V(p),V(I(2))),I(1)),(S(V(I(3)),V(I(1))),I(2)))),
 lambda:rep(16,lambda p:S(V(I(1),p),V(I(1),S(I(3)))),S(I(2),I(1))), lambda:rep(300,lambda p:V(p),S(S(I(2)),S(I(1)))),
 lambda:rep(10,lambda p:S(V(p,I(1)),V(p,I(2)))),   # two members alike but for the end
 lambda:wide(1,2000,lambda x:("s","w%d"%x)), lambda:numbers(200), lambda:wide(2,1000,lambda x:V(I(7),I(x))),
 lambda:wide(5,300,lambda x:V(*[I(7)]*100,I(x))),   # long members alike but for the end
 lambda:wide(4,3000,lambda x:V(I(x),I(x+4))),
 lambda:("m",[(V(I(x)),I(x)) for x in random.Random(3).sample(range(10**6),500)])]
def other(v):   # the same document with one number changed or added
    if v[0]=="m": return ("m",v[1]+[(("s","one more"),I(1))])
    return (v[0],v[1]+[("s","one more")]) if v[0] in "vle" else V(v)
def mix(v,r):
    if v[0]=="v": return (v[0],[mix(x,r) for x in v[1]])
    if v[0]=="m": o=[(mix(a,r),mix(b,r)) for a,b in v[1]]; r.shuffle(o); return ("m",o)
    if v[0]=="e": o=[mix(x,r) for x in v[1]]; r.shuffle(o); return ("e",o)
    return v
def lit(s): return q(s).replace("\x01","\\u0001")
def prog(seed):
    r=random.Random(seed); v=SHAPES[seed]() if seed<len(SHAPES) else val(r,r.randint(4,7))
    while v[0] not in "vlem": v=val(r,6)
    w=lit(out(order(v)))
    spell=(lambda x:out(mix(x,r))) if seed<len(SHAPES) else lambda x:txt(x,r)   # escapes in a long text need much memory in Wasm
    return f"""(ns t (:export [main]))
(defn main [] :i64
  (let [a (document-edn-read {lit(spell(v))}) b (document-edn-read {lit(spell(v))}) w {w}
        c (document-edn-read (document-edn-print a)) o (document-edn-read {lit(spell(other(v)))})]
    (+ (if (string=? (document-edn-print a) w) 1 0) (+ (if (string=? (document-edn-print b) w) 2 0)
      (+ (if (string=? (document-edn-print c) w) 4 0) (+ (if (document-equal? a b) 8 0)
        (if {'(or (document-equal? a o) ' if len(w)<6000 else '(or false '}(string=? (document-edn-print o) w)) 0 16)))))))
""",31
