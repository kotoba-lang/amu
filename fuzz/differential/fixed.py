"""Fixed programs of KOTOBA-1080, each with its answer: a number, a stop, or the refusal of the compiler. Preview.2 gave another
answer for the ones listed in the ADR. prog(k) -> (source, answer)."""
import struct
q=lambda s:'"'+s.replace("\\","\\\\").replace('"','\\"').replace("\n","\\n")+'"'
R=lambda s:f"(document-edn-read {q(s)})"
def eq(n,a,b,w=1): return (n,"",f"(if (document-equal? {R(a)} {R(b)}) 1 0)",w)
def pr(n,a,b): return (n,"",f"(if (= (document-edn-print {R(a)}) {q(b)}) 1 0)",1)
def tr(n,a): return (n,"",f"(document-count (document-vector {R(a)}))","TRAP")
DOC=[eq("set order","#{1 2}","#{2 1}"),eq("map order","{:a 1 :b 2}","{:b 2 :a 1}"),eq("nested","[{:b #{3 1 2} :a {:z 1 :y 2}}]","[{:a {:y 2 :z 1} :b #{2 3 1}}]"),
eq("set as key","{#{1 2} 1 :a 2}","{:a 2 #{2 1} 1}"),eq("map key order in key","{{:b 1 :a 2} 1}","{{:a 2 :b 1} 1}"),eq("differ","#{1 2}","#{1 3}",0),eq("list vs vector","(1 2)","[1 2]",0),
eq("plus","+1","1"),eq("minus zero","-0","0"),eq("zeros","[007 -012]","[7 -12]"),eq("escape",'"\\u0041\\u00e9"','"Aé"'),eq("pair",'"\\ud83d\\ude00"','"😀"'),eq("newline",'"a\nb"','"a\\nb"'),eq("f64","1.50","1.5"),
("read = built set","",f"(if (document-equal? {R('#{3 1 2}')} {R('#{1 2 3}')}) 1 0)",1),
("built vs read","",f"(if (= (document-edn-print (document-map (document-keyword :b) (document-i64 1) (document-keyword :a) (document-vector (document-i64 1) (document-i64 2)))) (document-edn-print {R('{:b 1, :a [1  2]}')})) 1 0)",1),
("set-contains nested","",f"(if (document-set-contains? {R('#{#{1 2} 5}')} {R('#{2 1}')}) 1 0)",1),
("map get by set key","",f"(if (option-some?-of [:option :document] (document-get {R('{#{1 2} 9}')} {R('#{2 1}')})) 1 0)",1),
("assoc after read keeps order","",f"(if (= (document-edn-print (document-assoc {R('{:c 3 :a 1}')} (document-keyword :b) (document-i64 2))) {q('{:a 1 :b 2 :c 3}')}) 1 0)",1),
("merge equal","",f"(if (document-equal? (document-merge {R('{:c 3 :a 1}')} {R('{:b 2}')}) {R('{:b 2 :a 1 :c 3}')}) 1 0)",1),
("sort equal members","",f"(if (= (document-edn-print (document-vector-sort {R('[#{2 1} 3 #{1}]')})) (document-edn-print (document-vector-sort {R('[#{1} #{1 2} 3]')}))) 1 0)",1),
pr("print sorted","{:b 1 , :a 2} ; c\n","{:a 2 :b 1}"),pr("empty","#{}","#{}"),pr("tag",'[#kotoba/bytes "00ff" 1]','[#kotoba/bytes "00ff" 1]'),pr("tag set",'#{#kotoba/cid "bafy" 1}','#{#kotoba/cid "bafy" 1}'),
("tag count","",'(document-count '+R('[#kotoba/bytes "00ff" 1]')+')',2),
pr("max","[9223372036854775807 -9223372036854775808 -0009223372036854775808]","[9223372036854775807 -9223372036854775808 -9223372036854775808]"),pr("ctl",'"\\u0001\\u001f\\u000a"','"\\u0001\\u001f\\n"'),pr("charlit","[\\a \\( x]","[\\a \\( x]"),
pr("len order",'#{"bbbbbbbbbb" "c" "aa"}','#{"bbbbbbbbbb" "c" "aa"}'),
]+[tr(repr(x),x) for x in ["","  ","[1 2","1 2","]","[1)","{:a}","{:a 1 :a 2}","#{1 1}","#{1 2 1}","#{+1 1}",'"abc','"\\q"','"\\u12"','"\\ud800"',"9223372036854775808","-9223372036854775809","99999999999999999999",":","[:]","#_x","#inst \"x\"","(1 2]"]]
P=[("doc "+n,"(ns t (:export [main]))\n(defn main [] :i64 "+e+")\n","stop" if w=="TRAP" else w) for n,_,e,w in DOC]
# f64 -> i64 and f32 -> i64: outside the range and NaN stop, everything else truncates toward zero
def dbl(b): return struct.unpack("<d",struct.pack("<Q",b))[0]
def sgl(b): return struct.unpack("<f",struct.pack("<I",b))[0]
def conv(x): return "stop" if x!=x or not -2.0**63<=x<2.0**63 else int(x)
s=lambda b,n:b-(1<<n) if b>>(n-1) else b
F="(ns t (:export [main]))\n"
for b in [0x7ff8000000000001,0x7ff0000000000001,0xfff8000000000000,0x7ff0000000000000,0xfff0000000000000,0x43e0000000000000,0x43dfffffffffffff,0xc3e0000000000000,0xc3e0000000000001,0xc3dfffffffffffff,0,1<<63,1,0x3fefffffffffffff,0xbfefffffffffffff,0x4340000000000001,0x7e37e43c8800759c,0x400e000000000000,0xc00e000000000000]:
    P+=[(f"f64 {b:x} call",F+f"(defn- g [b :i64] :i64 (f64-to-i64-truncating (f64-from-bits b)))\n(defn main [] :i64 (g {s(b,64)}))\n",conv(dbl(b))),
        (f"f64 {b:x} loop",F+f"(defn main [] :i64 (loop [i 0 a 0] (if (= i 3) a (recur (+ i 1) (f64-to-i64-truncating (f64-from-bits (+ {s(b,64)} (* 0 i))))))))\n",conv(dbl(b)))]
for b in [0x5f000000,0x5effffff,0xdf000000,0xdf000001,0x7fc00000,0x7f800000,0xff800000,0x40700000]:
    P.append((f"f32 {b:x}",F+f"(defn- g [b :i64] :i64 (f32-to-i64-truncating (f32-from-bits b)))\n(defn main [] :i64 (g {s(b,32)}))\n",conv(sgl(b))))
# the entry of a program, the same rule and text on every system
M="refused EABI "
P+=[("no main","(ns a (:export [f]))\n(defn f [] :i64 1)\n",M+"no 'main' function found (add (defn main [] :i64 42))"),
 ("main with a parameter",F+"(defn main [x :i64] :i64 x)\n",M+"'main' must take 0 arguments (found 1)"),
 ("main returns a string",F+'(defn main [] :string "x")\n',M+"'main' must return :i64 (found :string)"),
 ("main returns a string, inferred",F+'(defn main [] "x")\n',M+"'main' must return :i64 (found :string)"),
 ("main returns a bool",F+"(defn main [] :bool true)\n",M+"'main' must return :i64 (found :bool)"),
 ("main not exported","(ns a (:export [f]))\n(defn f [] :i64 1)\n(defn main [] :i64 1)\n",M+"'main' is not exported (add (:export [main]) to ns)"),
 ("main private","(ns a (:export [f]))\n(defn f [] :i64 1)\n(defn- main [] :i64 1)\n",M+"'main' must be defined with defn"),
 ("main is a constant","(ns a (:export [f]))\n(defn f [] :i64 1)\n(def main 3)\n",M+"'main' must be defined with defn"),
 ("another export","(ns a (:export [main f]))\n(defn f [s :string] :string s)\n(defn main [] :i64 (string-length (f \"abc\")))\n",3),
 ("no export clause","(ns a)\n(defn f [x :i64] :i64 x)\n(defn main [] :i64 (f 42))\n",42),
 ("no ns","(defn f [x :i64] :i64 x)\n(defn main [] :i64 (f 42))\n",42)]
P+=[(f"def {n}",F+f"(def {n} 0)\n(defn main [] :i64 1)\n","refused E2001") for n in ("true","false","nil")]
def prog(k): return P[k][1:]
def name(k): return P[k][0]
def count(): return len(P)
