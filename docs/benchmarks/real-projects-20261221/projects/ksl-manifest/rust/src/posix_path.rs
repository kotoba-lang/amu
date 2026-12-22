fn segments(p: &str) -> Vec<(usize, usize)> {
    let bs = p.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bs.len() {
        match bs[i..].iter().position(|&b| b == b'/') {
            None => {
                out.push((i, bs.len()));
                break;
            }
            Some(off) => {
                let j = i + off;
                if j > i {
                    out.push((i, j));
                }
                i = j + 1;
            }
        }
    }
    out
}

pub fn basename(p: &str) -> String {
    let segs = segments(p);
    match segs.last() {
        None => String::new(),
        Some(&(s, e)) => p[s..e].to_string(),
    }
}

pub fn dirname(p: &str) -> String {
    if p.is_empty() {
        return ".".to_string();
    }
    let root = p.starts_with('/');
    let segs = segments(p);
    let end = match segs.last() {
        None => -1isize,
        Some(&(s, _)) => s as isize - 1,
    };
    if end < 1 {
        if root { "/".to_string() } else { ".".to_string() }
    } else if root && end == 1 {
        "//".to_string()
    } else {
        p[..end as usize].to_string()
    }
}

pub fn normalize(p: &str) -> String {
    if p.is_empty() {
        return ".".to_string();
    }
    let abs = p.starts_with('/');
    let segs = segments(p);
    let trailing = segs.is_empty() || segs.last().unwrap().1 < p.len();
    let mut st: Vec<(usize, usize)> = Vec::new();
    for &(s, e) in &segs {
        let part = &p[s..e];
        if part == "." {
            continue;
        }
        if part == ".." {
            if let Some(&(ls, le)) = st.last() {
                if &p[ls..le] != ".." {
                    st.pop();
                    continue;
                }
            }
            if !abs {
                st.push((s, e));
            }
        } else {
            st.push((s, e));
        }
    }
    if st.is_empty() {
        return if abs {
            "/".to_string()
        } else if trailing {
            "./".to_string()
        } else {
            ".".to_string()
        };
    }
    let mut out = String::new();
    if abs {
        out.push('/');
    }
    for (i, &(s, e)) in st.iter().enumerate() {
        if i > 0 {
            out.push('/');
        }
        out.push_str(&p[s..e]);
    }
    if trailing {
        out.push('/');
    }
    out
}

pub fn join(a: &str, b: &str) -> String {
    if a.is_empty() && b.is_empty() {
        ".".to_string()
    } else if a.is_empty() {
        normalize(b)
    } else if b.is_empty() {
        normalize(a)
    } else {
        normalize(&format!("{}/{}", a, b))
    }
}
