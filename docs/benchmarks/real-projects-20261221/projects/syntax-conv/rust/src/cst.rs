#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, 32 | 9 | 10 | 13 | 12 | 44)
}

#[inline]
fn is_delim(b: u8) -> bool {
    matches!(b, 40 | 41 | 91 | 93 | 123 | 125 | 34 | 59)
}

#[inline]
fn is_atom_byte(b: u8) -> bool {
    !(is_ws(b) || is_delim(b))
}

#[inline]
fn is_digit(b: u8) -> bool {
    (48..=57).contains(&b)
}

fn atom_end(bs: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < bs.len() && is_atom_byte(bs[j]) {
        j += 1;
    }
    j
}

fn push_tok(v: &mut Vec<i64>, kind: i64, sub: i64, s: usize, e: usize) {
    v.push(kind);
    v.push(sub);
    v.push(s as i64);
    v.push(e as i64);
}

fn string_end(bs: &[u8], i: usize) -> Option<usize> {
    let mut j = i;
    while j < bs.len() {
        match bs[j] {
            92 => j += 2,
            34 => return Some(j + 1),
            _ => j += 1,
        }
    }
    None
}

fn line_end(bs: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < bs.len() && bs[j] != 10 {
        j += 1;
    }
    j
}

fn ws_end(bs: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < bs.len() && is_ws(bs[j]) {
        j += 1;
    }
    j
}

fn char_end(bs: &[u8], i: usize) -> usize {
    if i + 1 >= bs.len() {
        return bs.len();
    }
    let first = bs[i + 1];
    let k = if first < 192 {
        1
    } else if first < 224 {
        2
    } else if first < 240 {
        3
    } else {
        4
    };
    let after = (i + 1 + k).min(bs.len());
    atom_end(bs, after)
}

fn atom_sub(bs: &[u8], s: usize, e: usize) -> i64 {
    let b = bs[s];
    if b == 58 {
        1
    } else if is_digit(b) || ((b == 43 || b == 45) && s + 1 < e && is_digit(bs[s + 1])) {
        2
    } else {
        0
    }
}

fn close_kind(b: u8) -> i64 {
    if b == 41 {
        0
    } else if b == 93 {
        1
    } else {
        2
    }
}

fn complete(st: &mut Vec<i64>) {
    while st[0] != 0 {
        let d = st[0] as usize;
        let t = st[d];
        if t < 0 {
            return;
        }
        if t > 1 {
            st[d] = t - 1;
            return;
        }
        st[0] -= 1;
    }
}

fn st_push(st: &mut Vec<i64>, x: i64) {
    let d = st[0] + 1;
    st[0] = d;
    if (d as usize) < st.len() {
        st[d as usize] = x;
    } else {
        st.push(x);
    }
}

fn fail(code: i64, pos: usize) -> Vec<i64> {
    vec![code, pos as i64]
}

pub fn read(src: &str) -> Vec<i64> {
    let bs = src.as_bytes();
    let n = bs.len();
    let mut toks = Vec::new();
    let mut st = vec![0i64];
    let mut i = 0;
    while i < n {
        let b = bs[i];
        if is_ws(b) {
            let e = ws_end(bs, i);
            push_tok(&mut toks, 0, 0, i, e);
            i = e;
        } else if b == 59 {
            let e = line_end(bs, i);
            push_tok(&mut toks, 1, 0, i, e);
            i = e;
        } else if matches!(b, 40 | 91 | 123) {
            let (sub, cl) = match b {
                40 => (0, 41),
                91 => (1, 93),
                _ => (2, 125),
            };
            push_tok(&mut toks, 2, sub, i, i + 1);
            st_push(&mut st, -(2 + close_kind(cl)));
            i += 1;
        } else if matches!(b, 41 | 93 | 125) {
            let d = st[0] as usize;
            if d == 0 || st[d] >= 0 {
                return fail(if d == 0 { 3 } else { 5 }, i);
            }
            if -(2 + close_kind(b)) == st[d] {
                push_tok(&mut toks, 3, 0, i, i + 1);
                st[0] -= 1;
                complete(&mut st);
                i += 1;
            } else {
                return fail(3, i);
            }
        } else if b == 34 {
            match string_end(bs, i + 1) {
                Some(e) => {
                    push_tok(&mut toks, 4, 0, i, e);
                    complete(&mut st);
                    i = e;
                }
                None => return fail(1, i),
            }
        } else if b == 92 {
            let e = char_end(bs, i);
            push_tok(&mut toks, 6, 0, i, e);
            complete(&mut st);
            i = e;
        } else if matches!(b, 39 | 96 | 64) {
            push_tok(&mut toks, 8, 0, i, i + 1);
            st_push(&mut st, 1);
            i += 1;
        } else if b == 126 {
            let e = if i + 1 < n && bs[i + 1] == 64 {
                i + 2
            } else {
                i + 1
            };
            push_tok(&mut toks, 8, 0, i, e);
            st_push(&mut st, 1);
            i = e;
        } else if b == 94 {
            push_tok(&mut toks, 10, 0, i, i + 1);
            st_push(&mut st, 2);
            i += 1;
        } else if b == 35 {
            if i + 1 >= n {
                return fail(6, i);
            }
            match bs[i + 1] {
                95 => {
                    push_tok(&mut toks, 9, 0, i, i + 2);
                    st_push(&mut st, 1);
                    i += 2;
                }
                40 => {
                    push_tok(&mut toks, 2, 3, i, i + 2);
                    st_push(&mut st, -2);
                    i += 2;
                }
                123 => {
                    push_tok(&mut toks, 2, 4, i, i + 2);
                    st_push(&mut st, -4);
                    i += 2;
                }
                39 => {
                    push_tok(&mut toks, 8, 0, i, i + 2);
                    st_push(&mut st, 1);
                    i += 2;
                }
                33 => {
                    let e = line_end(bs, i);
                    push_tok(&mut toks, 1, 0, i, e);
                    i = e;
                }
                34 => match string_end(bs, i + 2) {
                    Some(e) => {
                        push_tok(&mut toks, 5, 0, i, e);
                        complete(&mut st);
                        i = e;
                    }
                    None => return fail(2, i),
                },
                63 => {
                    let p = if i + 2 < n && bs[i + 2] == 64 {
                        i + 3
                    } else {
                        i + 2
                    };
                    if p < n && bs[p] == 40 {
                        push_tok(&mut toks, 2, 5, i, p + 1);
                        st_push(&mut st, -2);
                        i = p + 1;
                    } else {
                        return fail(6, i);
                    }
                }
                35 => {
                    let e = atom_end(bs, i + 2);
                    push_tok(&mut toks, 7, 0, i, e);
                    complete(&mut st);
                    i = e;
                }
                _ => {
                    let e = atom_end(bs, i + 1);
                    if e == i + 1 {
                        return fail(6, i);
                    }
                    push_tok(&mut toks, 8, 0, i, e);
                    st_push(&mut st, 1);
                    i = e;
                }
            }
        } else {
            let e = atom_end(bs, i);
            push_tok(&mut toks, 7, atom_sub(bs, i, e), i, e);
            complete(&mut st);
            i = e;
        }
    }
    if st[0] != 0 {
        let d = st[0] as usize;
        return fail(if st[d] < 0 { 4 } else { 5 }, n);
    }
    let mut out = fail(0, n);
    out.extend_from_slice(&toks);
    out
}

pub fn tok_count(r: &[i64]) -> usize {
    (r.len() - 2) / 4
}
