use crate::cst;

#[inline]
fn t_kind(r: &[i64], k: usize) -> i64 { r[2 + 4 * k] }
#[inline]
fn t_sub(r: &[i64], k: usize) -> i64 { r[3 + 4 * k] }
#[inline]
fn t_start(r: &[i64], k: usize) -> usize { r[4 + 4 * k] as usize }
#[inline]
fn t_end(r: &[i64], k: usize) -> usize { r[5 + 4 * k] as usize }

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

fn span_text<'a>(src: &'a str, r: &[i64], a: usize, b: usize) -> &'a str {
    if a >= b { "" } else { &src[t_start(r, a)..t_end(r, b - 1)] }
}

fn head_text<'a>(src: &'a str, r: &[i64], k: usize, n: usize) -> &'a str {
    if t_kind(r, k) == 2 && t_sub(r, k) == 0 {
        let ks = kids(r, k, n);
        if !ks.is_empty() && t_kind(r, ks[0].0) == 7 {
            return span_text(src, r, ks[0].0, ks[0].1);
        }
    }
    ""
}

fn base_name(s: &str) -> &str {
    match s.rfind('/') {
        Some(i) => &s[i + 1..],
        None => s,
    }
}

fn test_head(h: &str) -> bool {
    matches!(base_name(h), "is" | "testing" | "are" | "deftest")
}

fn has_test_form(src: &str, r: &[i64], a: usize, b: usize, n: usize) -> bool {
    for j in a..b {
        if t_kind(r, j) == 2 && t_sub(r, j) == 0 && test_head(head_text(src, r, j, n)) {
            return true;
        }
    }
    false
}

fn tseq(src: &str, r: &[i64], ks: &[(usize, usize)], from: usize, n: usize) -> Option<String> {
    let cnt = ks.len().saturating_sub(from);
    if cnt == 0 {
        return Some("true".to_string());
    }
    let mut joined = String::new();
    for (idx, &(a, b)) in ks[from..].iter().enumerate() {
        let piece = if has_test_form(src, r, a, b, n) {
            tform(src, r, a, b, n)?
        } else {
            format!("(do {} true)", span_text(src, r, a, b))
        };
        if idx > 0 {
            joined.push(' ');
        }
        joined.push_str(&piece);
    }
    if cnt == 1 {
        Some(joined)
    } else {
        Some(format!("(and {})", joined))
    }
}

fn tform(src: &str, r: &[i64], a: usize, _b: usize, n: usize) -> Option<String> {
    match base_name(head_text(src, r, a, n)) {
        "is" => {
            let ks = kids(r, a, n);
            if ks.len() < 2 {
                return None;
            }
            let x = span_text(src, r, ks[1].0, ks[1].1);
            let xh = if t_kind(r, ks[1].0) == 2 {
                base_name(head_text(src, r, ks[1].0, n))
            } else {
                ""
            };
            if matches!(xh, "thrown?" | "thrown-with-msg?") {
                None
            } else {
                Some(x.to_string())
            }
        }
        "testing" => tseq(src, r, &kids(r, a, n), 2, n),
        "do" => tseq(src, r, &kids(r, a, n), 1, n),
        "let" => {
            let ks = kids(r, a, n);
            if ks.len() < 2 {
                return None;
            }
            let body = tseq(src, r, &ks, 2, n)?;
            Some(format!("(let {} {})", span_text(src, r, ks[1].0, ks[1].1), body))
        }
        _ => None,
    }
}

fn test_lib(s: &str) -> bool {
    matches!(s, "kotoba.test" | "clojure.test" | "cljs.test")
}

fn list_head(src: &str, r: &[i64], k: usize, n: usize, name: &str) -> bool {
    t_kind(r, k) == 2 && t_sub(r, k) == 0 && head_text(src, r, k, n) == name
}

fn ns_cuts(src: &str, r: &[i64], ks: &[(usize, usize)], n: usize) -> Vec<(usize, usize)> {
    let mut cuts = Vec::new();
    for &(ci, _) in ks.iter().skip(2) {
        if list_head(src, r, ci, n, ":require") {
            let cs = kids(r, ci, n);
            for j in 1..cs.len() {
                let vs = cs[j].0;
                if t_kind(r, vs) == 2 && t_sub(r, vs) == 1 {
                    let vk = kids(r, vs, n);
                    if !vk.is_empty() && test_lib(span_text(src, r, vk[0].0, vk[0].1)) {
                        cuts.push((t_end(r, cs[j - 1].1 - 1), t_end(r, cs[j].1 - 1)));
                    }
                }
            }
        }
    }
    cuts
}

fn ns_has_export(src: &str, r: &[i64], ks: &[(usize, usize)], n: usize) -> bool {
    ks.iter().skip(2).any(|&(ci, _)| list_head(src, r, ci, n, ":export"))
}

fn ns_text(src: &str, r: &[i64], a: usize, b: usize, n: usize) -> String {
    let ks = kids(r, a, n);
    let cuts = ns_cuts(src, r, &ks, n);
    let add = ks.len() > 1 && !ns_has_export(src, r, &ks, n);
    let s0 = t_start(r, a);
    let namee = if ks.len() > 1 { t_end(r, ks[1].1 - 1) } else { s0 };
    let mut out = String::new();
    let mut cur = if add {
        out.push_str(&src[s0..namee]);
        out.push_str("\n  (:export [main])");
        namee
    } else {
        s0
    };
    let end = t_end(r, b - 1);
    for (cs, ce) in cuts {
        out.push_str(&src[cur..cs]);
        cur = ce;
    }
    out.push_str(&src[cur..end]);
    out
}

fn main_def(names: &[String]) -> String {
    let mut out = String::from("\n(defn main [] :i64 (cond ");
    for (i, name) in names.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        out.push_str(&format!("(not ({})) {}", name, i + 1));
    }
    out.push_str(" :else 42))\n");
    out
}

pub fn convert(src: &str) -> String {
    let r = cst::read(src);
    if r[0] != 0 {
        return String::new();
    }
    let n = cst::tok_count(&r);
    let mut tops = Vec::new();
    let mut j = 0;
    loop {
        let m = skip_layout(&r, j, n);
        if m >= n {
            break;
        }
        let e = form_end(&r, m, n);
        tops.push((m, e));
        j = e;
    }
    let mut out = String::new();
    let mut names = Vec::new();
    let mut last = 0usize;
    let mut has_main = false;
    for (a, b) in tops {
        let h = base_name(head_text(src, &r, a, n));
        if h == "deftest" {
            let ks = kids(&r, a, n);
            if ks.len() < 2 {
                return String::new();
            }
            let body = match tseq(src, &r, &ks, 2, n) {
                Some(b) => b,
                None => return String::new(),
            };
            let name = span_text(src, &r, ks[1].0, ks[1].1);
            out.push_str(&src[last..t_start(&r, a)]);
            out.push_str(&format!("(defn {} [] :bool {})", name, body));
            names.push(name.to_string());
            last = t_end(&r, b - 1);
        } else if h == "ns" {
            out.push_str(&src[last..t_start(&r, a)]);
            out.push_str(&ns_text(src, &r, a, b, n));
            last = t_end(&r, b - 1);
        } else if h == "defn" {
            let ks = kids(&r, a, n);
            if ks.len() > 1 && span_text(src, &r, ks[1].0, ks[1].1) == "main" {
                has_main = true;
            }
        }
    }
    if names.is_empty() {
        return String::new();
    }
    out.push_str(&src[last..]);
    if !has_main {
        out.push_str(&main_def(&names));
    }
    out
}
