use crate::sha256;

fn line_end(t: &str, start: usize) -> usize {
    match t.as_bytes()[start..].iter().position(|&b| b == b'\n') {
        Some(off) => start + off,
        None => t.len(),
    }
}

fn is_hex64(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn part_ok(p: &str) -> bool {
    p != "." && p != ".."
}

fn ksl_path_v1(p: &str) -> bool {
    if p.is_empty() || p.len() > 4096 || !p.starts_with('/') {
        return false;
    }
    if p.len() != 1 && p.ends_with('/') {
        return false;
    }
    let bs = p.as_bytes();
    let mut seg = 1;
    for i in 1..=bs.len() {
        if i == bs.len() {
            return part_ok(&p[seg..i]);
        }
        if bs[i] == b'/' {
            if i <= seg || !part_ok(&p[seg..i]) {
                return false;
            }
            seg = i + 1;
        } else if bs[i] < 32 || bs[i] > 126 {
            return false;
        }
    }
    true
}

fn ksl_source_path(p: &str) -> bool {
    ksl_path_v1(p) && p.len() >= 8 && p.ends_with(".kotoba")
}

fn ksl_path_v2(p: &str) -> bool {
    if p.is_empty() || p.len() > 4096 || !p.starts_with('/') {
        return false;
    }
    let bs = p.as_bytes();
    let mut seg = 1;
    for i in 1..=bs.len() {
        if i == bs.len() {
            return p.len() == 1 || (i > seg && part_ok(&p[seg..i]));
        }
        if bs[i] == b'/' {
            if i <= seg || !part_ok(&p[seg..i]) {
                return false;
            }
            seg = i + 1;
        } else if bs[i] < 32 || bs[i] == 127 {
            return false;
        }
    }
    true
}

fn root_seen(t: &str, start: usize, stop: usize, path: &str) -> bool {
    let mut i = start;
    while i < stop {
        let e = line_end(t, i);
        let line = &t[i..e];
        if line.strip_prefix("root ") == Some(path) {
            return true;
        }
        i = e + 1;
    }
    false
}

fn hash_of<'a>(t: &'a str, path: &str) -> &'a str {
    let ee = line_end(t, 5);
    let mut i = ee + 1;
    while i < t.len() {
        let e = line_end(t, i);
        let line = &t[i..e];
        if line.len() > 70 && line.starts_with("file ") && &line[70..] == path {
            return &line[5..69];
        }
        i = e + 1;
    }
    ""
}

fn path_mappings(t: &str, wanted: &str) -> usize {
    let ee = line_end(t, 5);
    let mut i = ee + 1;
    let mut count = 0;
    while i < t.len() {
        let e = line_end(t, i);
        let line = &t[i..e];
        if let Some(rest) = line.strip_prefix("module ") {
            if let Some(sp) = rest.find(' ') {
                if &rest[sp + 1..] == wanted {
                    count += 1;
                }
            }
        }
        i = e + 1;
    }
    count
}

fn valid_mod_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 1024 && s.bytes().all(|b| b >= 33 && b != 127)
}

pub fn valid_v1(t: &str) -> bool {
    if t.len() < 12 || t.len() > 1048576 || !t.ends_with('\n') || !t.starts_with("KSL1\n") {
        return false;
    }
    let ee = line_end(t, 5);
    let entry_line = &t[5..ee];
    if !entry_line.starts_with("entry ") || !ksl_source_path(&entry_line[6..]) {
        return false;
    }
    let mut i = ee + 1;
    let mut roots = 0;
    let mut files = 0;
    let mut prev = "";
    while i < t.len() {
        let e = line_end(t, i);
        let line = &t[i..e];
        if let Some(path) = line.strip_prefix("root ") {
            if files != 0 || roots >= 16 || !ksl_path_v1(path) || root_seen(t, ee + 1, i, path) {
                return false;
            }
            roots += 1;
        } else if line.len() > 70 && line.starts_with("file ") && line.as_bytes()[69] == b' ' && is_hex64(&line[5..69]) {
            let path = &line[70..];
            if !ksl_source_path(path) || files >= 256 || path <= prev {
                return false;
            }
            prev = path;
            files += 1;
        } else {
            return false;
        }
        i = e + 1;
    }
    files > 0
}

pub fn valid_v2(t: &str) -> bool {
    if t.len() < 12 || t.len() > 1048576 || !t.ends_with('\n') || !t.starts_with("KSL2\n") {
        return false;
    }
    let ee = line_end(t, 5);
    let entry_line = &t[5..ee];
    if !entry_line.starts_with("entry ") {
        return false;
    }
    let entry_path = &entry_line[6..];
    if !ksl_path_v2(entry_path) || path_mappings(t, entry_path) != 1 {
        return false;
    }
    let mut i = ee + 1;
    let mut modules = 0;
    let mut files = 0;
    let mut prev_name = "";
    let mut prev_path = "";
    while i < t.len() {
        let e = line_end(t, i);
        let line = &t[i..e];
        if let Some(rest) = line.strip_prefix("module ") {
            let sp = match rest.find(' ') {
                Some(s) => s,
                None => return false,
            };
            let name = &rest[..sp];
            let path = &rest[sp + 1..];
            if files != 0 || modules >= 256 || !valid_mod_name(name) || name <= prev_name {
                return false;
            }
            if !ksl_path_v2(path) || path_mappings(t, path) != 1 || hash_of(t, path).len() != 64 {
                return false;
            }
            prev_name = name;
            modules += 1;
        } else if line.len() > 70 && line.starts_with("file ") && line.as_bytes()[69] == b' ' && is_hex64(&line[5..69]) {
            let path = &line[70..];
            if files >= 256 || !ksl_path_v2(path) || path <= prev_path || path_mappings(t, path) != 1 {
                return false;
            }
            prev_path = path;
            files += 1;
        } else {
            return false;
        }
        i = e + 1;
    }
    modules > 0 && modules == files
}

pub fn valid(t: &str) -> bool {
    if t.starts_with("KSL2\n") { valid_v2(t) } else { valid_v1(t) }
}

pub fn file_count(t: &str) -> i64 {
    let ee = line_end(t, 5);
    let mut i = ee + 1;
    let mut count = 0;
    while i < t.len() {
        let e = line_end(t, i);
        if t[i..e].starts_with("file ") {
            count += 1;
        }
        i = e + 1;
    }
    count
}

pub fn check_text(t: &str, path: &str, content: &str) -> bool {
    let expected = hash_of(t, path);
    expected.len() == 64 && expected == sha256::sha256_text(content)
}
