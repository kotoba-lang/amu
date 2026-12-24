"""A program may define a function or a constant with the name of any library function (KOTOBA-1080). One program for each
library name and shape; reserved names must be refused with a file and line (E2001), never with another message.
prog(k) -> (source, result); the names are read from the compiler sources."""
import os,re
S=os.path.join(os.path.dirname(os.path.abspath(__file__)),"../../seed/")
def names():
    s=open(S+"20-names.kotoba").read(); t=open(S+"21-check.kotoba").read()
    n=set(re.findall(r"^\s+-?\d+ HD-[A-Z0-9-]+\s+; ([^\s(]+)",s,re.M))|{x for x in re.findall(r"\(defn- ([^\s\[]+) \[",t.replace('\\"','"')) if not x.startswith(("ck-","nm-"))}
    n|=set(re.findall(r";\s*([a-z][a-z0-9?!*<>=/-]+)$",t,re.M))
    return sorted(x for x in n if re.fullmatch(r"[^\s\"';()\[\]{},@^`~\\]+",x) and x[0]!=":" and x not in OWN)
OWN={"wa","wb","wc","main","x","y","z","a","b","p","q","r","v"}|set("defn- defn let if - = string-length string-from-i64 document-equal? document-edn-read document-edn-print vector-at".split())
W='''(defn- wa [] :i64 (let [a (document-edn-read "{:b [1.5 \\\\"x\\\\"] :a #{2 1}}") b (document-edn-read "{:a #{1 2} :b [1.50 \\\\"\\\\\\\\u0078\\\\"]}")] (if (document-equal? a b) (string-length (document-edn-print a)) 0)))
(defn- wb [v :vector-i64] :i64 (let [[p q & r] v] (- (vector-at r 0) p)))
(defn- wc [] :i64 (string-length (string-from-i64 12345)))
'''.replace('\\\\','\\')
RESERVED=re.compile("E2001")
def prog(k):
    N=names(); n,(d,c,add)=N[k//4],[("(defn- %s [x :i64] :i64 (- x 1000))","(%s 5)",-995),("(defn- %s [x :i64 y :i64] :i64 (- (- x 1000) (- y 1)))","(%s 5 1)",-995),
      ("(defn- %s [x :i64 y :i64 z :i64] :i64 (- (- x 1000) (- y (- z 1))))","(%s 5 1 2)",-995),("(def %s 7)","%s",7)][k%4]
    return "(ns t (:export [main]))\n"+d%n+"\n"+W+f"(defn main [] :i64 (- (- (wa) (wb [10 2 33])) (- (wc) {c%n})))\n",f"{add-4} or refused E2001"
def count(): return 4*len(names())
