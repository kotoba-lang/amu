mod cst;

#[inline]
fn t_kind(r: &[i64], k: usize) -> i64 { r[2 + 4 * k] }
#[inline]
fn t_sub(r: &[i64], k: usize) -> i64 { r[3 + 4 * k] }
#[inline]
fn t_start(r: &[i64], k: usize) -> usize { r[4 + 4 * k] as usize }
#[inline]
fn t_end(r: &[i64], k: usize) -> usize { r[5 + 4 * k] as usize }

fn tok_text<'a>(src: &'a str, r: &[i64], k: usize) -> &'a str {
    &src[t_start(r, k)..t_end(r, k)]
}

fn is_layout(r: &[i64], k: usize) -> bool {
    matches!(t_kind(r, k), 0 | 1)
}

fn skip_layout(r: &[i64], mut k: usize, n: usize) -> usize {
    while k < n && is_layout(r, k) {
        k += 1;
    }
    k
}

fn form_end(r: &[i64], k: usize, n: usize) -> usize {
    match t_kind(r, k) {
        2 => {
            let mut j = k + 1;
            let mut depth = 1usize;
            while j < n {
                if t_kind(r, j) == 2 {
                    depth += 1;
                } else if t_kind(r, j) == 3 {
                    if depth == 1 {
                        return j + 1;
                    }
                    depth -= 1;
                }
                j += 1;
            }
            n
        }
        8 | 9 => {
            let m = skip_layout(r, k + 1, n);
            if m >= n { n } else { form_end(r, m, n) }
        }
        10 => {
            let m = skip_layout(r, k + 1, n);
            if m >= n {
                n
            } else {
                let e = form_end(r, m, n);
                let m2 = skip_layout(r, e, n);
                if m2 >= n { n } else { form_end(r, m2, n) }
            }
        }
        _ => k + 1,
    }
}

fn kids(r: &[i64], k: usize, n: usize) -> Vec<(usize, usize)> {
    let close = form_end(r, k, n) - 1;
    let mut out = Vec::new();
    let mut j = k + 1;
    loop {
        let m = skip_layout(r, j, close);
        if m >= close {
            return out;
        }
        let e = form_end(r, m, n);
        out.push((m, e));
        j = e;
    }
}

fn pct_index(t: &str) -> i64 {
    let bs = t.as_bytes();
    if bs.is_empty() || bs[0] != b'%' {
        return 0;
    }
    if bs.len() == 1 {
        return 1;
    }
    if bs.len() == 2 && bs[1] == b'&' {
        return -1;
    }
    let mut v = 0i64;
    for &c in &bs[1..] {
        if (b'0'..=b'9').contains(&c) {
            v = v * 10 + (c - b'0') as i64;
        } else {
            return 0;
        }
    }
    v
}

fn max_pct(src: &str, r: &[i64], a: usize, b: usize) -> i64 {
    let mut mx = 0i64;
    for j in a..b {
        if t_kind(r, j) == 2 && t_sub(r, j) == 3 {
            return -2;
        }
        if t_kind(r, j) == 7 {
            let ix = pct_index(tok_text(src, r, j));
            if ix == -1 {
                return -1;
            }
            if ix > mx {
                mx = ix;
            }
        }
    }
    mx
}

fn discard_end(r: &[i64], j: usize, b: usize, n: usize) -> Option<usize> {
    let mut m = j;
    let mut k = 0usize;
    loop {
        let m2 = skip_layout(r, m, b);
        if m2 < b && t_kind(r, m2) == 9 {
            m = m2 + 1;
            k += 1;
        } else {
            m = m2;
            break;
        }
    }
    for _ in 0..k {
        if m >= b {
            return None;
        }
        m = skip_layout(r, form_end(r, m, n), b);
    }
    Some(m)
}

fn arm_index(src: &str, r: &[i64], ks: &[(usize, usize)], feature: &str) -> Option<usize> {
    let mut i = 0;
    while i < ks.len() {
        let s = t_start(r, ks[i].0);
        let e = t_end(r, ks[i].1 - 1);
        if &src[s..e] == feature {
            return Some(i + 1);
        }
        i += 2;
    }
    None
}

fn ns_name<'a>(src: &'a str, r: &[i64]) -> &'a str {
    let n = cst::tok_count(r);
    for j in 0..n.saturating_sub(1) {
        if t_kind(r, j) == 2 && t_sub(r, j) == 0 {
            let h = skip_layout(r, j + 1, n);
            if h < n && t_kind(r, h) == 7 && tok_text(src, r, h) == "ns" {
                let m = skip_layout(r, h + 1, n);
                return if m < n && t_kind(r, m) == 7 {
                    tok_text(src, r, m)
                } else {
                    ""
                };
            }
        }
    }
    ""
}

fn auto_kw(t: &str, ns: &str) -> Option<String> {
    if !ns.is_empty() && t.len() > 2 && t.starts_with("::") && !t.contains('/') {
        Some(format!(":{}/{}", ns, &t[2..]))
    } else {
        None
    }
}

fn rw(src: &str, r: &[i64], a: usize, b: usize, n: usize, pct: bool, ns: &str, out: &mut String) -> bool {
    let mut j = a;
    while j < b {
        let kd = t_kind(r, j);
        if kd == 9 {
            match discard_end(r, j, b, n) {
                Some(e) => j = e,
                None => return false,
            }
        } else if kd == 2 && t_sub(r, j) == 3 {
            let e = form_end(r, j, n);
            let mx = max_pct(src, r, j + 1, e - 1);
            if mx < 0 {
                return false;
            }
            let mut inner = String::new();
            if !rw(src, r, j + 1, e - 1, n, true, ns, &mut inner) {
                return false;
            }
            out.push_str("(fn [");
            for i in 1..=mx {
                if i > 1 {
                    out.push(' ');
                }
                out.push('p');
                out.push_str(&i.to_string());
            }
            out.push_str("] (");
            out.push_str(&inner);
            out.push_str("))");
            j = e;
        } else if kd == 2 && t_sub(r, j) == 5 {
            let e = form_end(r, j, n);
            let ks = kids(r, j, n);
            let splice = t_end(r, j) - t_start(r, j) > 3;
            if ks.len() % 2 != 0 {
                return false;
            }
            let k2 = arm_index(src, r, &ks, ":kotoba")
                .or_else(|| arm_index(src, r, &ks, ":default"));
            if let Some(idx) = k2 {
                let (fa, fb) = ks[idx];
                let is_vec = splice && t_kind(r, fa) == 2 && t_sub(r, fa) == 1;
                if !rw(src, r, if is_vec { fa + 1 } else { fa }, if is_vec { fb - 1 } else { fb }, n, pct, ns, out) {
                    return false;
                }
            }
            j = e;
        } else if kd == 8 && tok_text(src, r, j) == "'" && skip_layout(r, j + 1, b) < b && t_kind(r, skip_layout(r, j + 1, b)) == 7 {
            let m = skip_layout(r, j + 1, b);
            out.push_str("(quote ");
            out.push_str(tok_text(src, r, m));
            out.push(')');
            j = m + 1;
        } else if kd == 7 && pct && pct_index(tok_text(src, r, j)) > 0 {
            out.push('p');
            out.push_str(&pct_index(tok_text(src, r, j)).to_string());
            j += 1;
        } else if kd == 7 {
            if let Some(kw) = auto_kw(tok_text(src, r, j), ns) {
                out.push_str(&kw);
            } else {
                out.push_str(tok_text(src, r, j));
            }
            j += 1;
        } else {
            out.push_str(tok_text(src, r, j));
            j += 1;
        }
    }
    true
}

fn convert(src: &str) -> String {
    let r = cst::read(src);
    if r[0] != 0 {
        return String::new();
    }
    let ns = ns_name(src, &r);
    let n = cst::tok_count(&r);
    let mut out = String::new();
    if rw(src, &r, 0, n, n, false, ns, &mut out) {
        out
    } else {
        String::new()
    }
}

fn same(got: &str, want: &str) -> i64 {
    if got == want { 0 } else { 1 }
}

fn case_anon_fn() -> i64 {
    same(&convert("(map #(+ % 1) xs)"), "(map (fn [p1] (+ p1 1)) xs)")
        + same(&convert("(reduce #(+ %1 %2) 0 xs)"), "(reduce (fn [p1 p2] (+ p1 p2)) 0 xs)")
        + same(&convert("(run #(f % %3))"), "(run (fn [p1 p2 p3] (f p1 p3)))")
        + same(&convert("(thunk #(g))"), "(thunk (fn [] (g)))")
        + same(&convert("(a #(b #?(:clj % :default %2)))"), "(a (fn [p1 p2] (b p2)))")
}

fn case_discard() -> i64 {
    same(&convert("(f #_(dead 1) x)"), "(f x)")
        + same(&convert("[1 #_2 #_#_3 4 5]"), "[1 5]")
        + same(&convert("#_ (a) (b)"), "(b)")
}

fn case_reader_conditional() -> i64 {
    same(&convert("(f #?(:clj 1 :default 2))"), "(f 2)")
        + same(&convert("(f #?(:clj 1 :kotoba 3 :default 2))"), "(f 3)")
        + same(&convert("(f #?(:clj 1 :cljs 2) x)"), "(f  x)")
        + same(&convert("[a #?@(:default [b c]) d]"), "[a b c d]")
        + same(&convert("(f #?@(:clj [1 2]) x)"), "(f  x)")
        + same(&convert("(f #?(:default #(inc %)))"), "(f (fn [p1] (inc p1)))")
}

fn case_unchanged() -> i64 {
    same(&convert("(ns a (:require [b :as c]))\n(defn f [x] (+ x 1)) ; keep\n"),
         "(ns a (:require [b :as c]))\n(defn f [x] (+ x 1)) ; keep\n")
        + same(&convert("(f \"#(not % touched)\" x)"), "(f \"#(not % touched)\" x)")
}

fn case_quote() -> i64 {
    same(&convert("(f 'x 'a/b)"), "(f (quote x) (quote a/b))")
        + same(&convert("(f \"'x\" '(1 2))"), "(f \"'x\" '(1 2))")
        + same(&convert("(f #(g 'x %))"), "(f (fn [p1] (g (quote x) p1)))")
}

fn case_auto_keyword() -> i64 {
    same(&convert("(ns a.b)\n(f ::x {::y 1})"), "(ns a.b)\n(f :a.b/x {:a.b/y 1})")
        + same(&convert("(ns a.b)\n(f ::al/x \"::s\")"), "(ns a.b)\n(f ::al/x \"::s\")")
        + same(&convert("(f ::x)"), "(f ::x)")
}

fn case_refusals() -> i64 {
    same(&convert("(map #(apply f %&) xs)"), "")
        + same(&convert("(map #(#(inc %) %) xs)"), "")
        + same(&convert("(f #?(:clj 1 :default))"), "")
        + same(&convert("(f #(g %"), "")
        + same(&convert(""), "")
}

fn main() {
    let failed = case_anon_fn()
        + case_discard()
        + case_reader_conditional()
        + case_unchanged()
        + case_quote()
        + case_auto_keyword()
        + case_refusals();
    println!("{}", failed);
}
