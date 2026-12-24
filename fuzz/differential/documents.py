"""Random documents, each written twice with shuffled maps and sets and different spellings of the same numbers and
strings, and built once with the constructors: equal ones must be document-equal? and print alike, different ones must not.
prog(seed) -> (source, 4095), one bit for each of the 12 documents."""
import random
q=lambda s:'"'+s.replace("\\","\\\\").replace('"','\\"').replace("\n","\\n")+'"'
def val(r,d):
    k=r.random()
    if d==0 or k<.45:
        return r.choice([lambda:("i",r.choice([0,1,-1,2,10,11,100,-5,9223372036854775807,-9223372036854775808,r.randint(-999,99999)])),lambda:("s",r.choice(["","a","b","ab","B","a\"q","x\\y","l\nn","é","😀","abcdefghij","abcdefghijk","\x01"])),
          lambda:("k",r.choice([":a",":b",":ab",":z",":a/b",":Z",":abcdefghijkl"])),lambda:("n",),lambda:("b",r.random()<.5),lambda:("y",r.choice(["x","y","foo","a-b"])) ])()
    if k<.6: return ("v",[val(r,d-1) for _ in range(r.randint(0,4))])
    if k<.66: return ("l",[val(r,d-1) for _ in range(r.randint(0,3))])
    if k<.82:
        o=[]; [o.append(x) for x in (val(r,d-1) for _ in range(r.randint(0,6))) if key(x) not in map(key,o)]; return ("e",o)
    o=[]
    for _ in range(r.randint(0,6)):
        a=val(r,d-1) if r.random()<.35 else ("k",":"+r.choice("abcdefgh")*r.randint(1,3))
        if key(a) not in [key(x) for x,_ in o]: o.append((a,val(r,d-1)))
    return ("m",o)
def key(v):
    t=v[0]
    if t in "vl": return (t,tuple(map(key,v[1])))
    if t=="e": return (t,frozenset(map(key,v[1])))
    if t=="m": return (t,frozenset((key(a),key(b)) for a,b in v[1]))
    return v
def esc(s,r):
    o=""
    for c in s:
        n=ord(c)
        if c in '"\\': o+="\\"+c if r.random()<.7 else "\\u%04X"%n
        elif c=="\n": o+=r.choice(["\n","\\n","\\u000a"])
        elif n<32: o+="\\u%04x"%n
        elif n>65535 and r.random()<.5: n-=65536; o+="\\u%04x\\u%04x"%(0xd800+(n>>10),0xdc00+(n&1023))
        elif n<65536 and r.random()<.15: o+="\\u%04x"%n
        else: o+=c
    return '"'+o+'"'
def txt(v,r):
    t=v[0]; sp=lambda:r.choice([" "," ",",","\n","  "," ;c }\n"])
    if t=="i": return ("-" if v[1]<0 else r.choice(["","","+"]))+r.choice(["","","00"])*(abs(v[1])<10**15)+str(abs(v[1]))
    if t=="s": return esc(v[1],r)
    if t in "ky": return v[1]
    if t=="n": return "nil"
    if t=="b": return "true" if v[1] else "false"
    if t=="m": o=list(v[1]); r.shuffle(o); return "{"+sp().join(txt(a,r)+sp()+txt(b,r) for a,b in o)+"}"
    o=list(v[1]); 
    if t=="e": r.shuffle(o)
    return {"v":"[","l":"(","e":"#{"}[t]+sp().join(txt(a,r) for a in o)+{"v":"]","l":")","e":"}"}[t]
def con(v):
    t=v[0]
    if t=="i": return f"(document-i64 {v[1]})"
    if t=="s": return f"(document-string {q(v[1]).replace(chr(1),chr(92)+'u0001')})"
    if t=="k": return f"(document-keyword {v[1]})"
    if t=="y": return f"(document-symbol (quote {v[1]}))"
    if t=="n": return "(document-null)"
    if t=="b": return f"(document-bool {'true' if v[1] else 'false'})"
    if t=="m": return "(document-map "+" ".join(con(a)+" "+con(b) for a,b in v[1])+")"
    return {"v":"(document-vector ","l":"(document-list ","e":"(document-set "}[t]+" ".join(map(con,v[1]))+")"
def prog(seed):
    r=random.Random(seed); fs=[]
    for i in range(12):
        v=val(r,3); u=val(r,3) if r.random()<.5 else v; same=key(u)==key(v)
        a,b=q(txt(v,r)),q(txt(u,r)); cs=con(v)
        fs.append(f"(defn- g{i} [] :bool (let [a (document-edn-read {a}) b (document-edn-read {b}) c {cs}] (and (= (document-equal? a b) {'true' if same else 'false'}) (and (= (string=? (document-edn-print a) (document-edn-print b)) {'true' if same else 'false'}) (string=? (document-edn-print a) (document-edn-print c))))))")
    return "(ns t (:export [main]))\n"+"\n".join(fs)+"\n(defn main [] :i64 "+"(+ "*11+"(if (g0) 1 0) "+" ".join(f"(if (g{i}) {1<<i} 0))" for i in range(1,12))+")\n",4095
