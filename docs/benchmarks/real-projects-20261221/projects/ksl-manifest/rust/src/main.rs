mod ksl_lock;
mod posix_path;
mod sha256;
mod source_path;

#[inline]
fn hash_step(h: i64, b: i64) -> i64 {
    (h * 131 + b) & 2147483647
}

fn hash_str(mut h: i64, s: &str) -> i64 {
    for &b in s.as_bytes() {
        h = hash_step(h, b as i64);
    }
    h
}

fn hash_bool(h: i64, v: bool) -> i64 {
    hash_step(h, if v { 1 } else { 0 })
}

fn run_once(mut h: i64) -> i64 {
    let body_a = "(ns app.core (:export [main]))\n(defn main [] :i64 42)\n";
    let body_b = "(ns app.util (:export [inc1]))\n(defn inc1 [x :i64] :i64 (+ x 1))\n";
    let h_a = sha256::sha256_text(body_a);
    let h_b = sha256::sha256_text(body_b);
    let p_a = source_path::resolve_module_path("/proj/src/../src", "app.core");
    let p_b = source_path::resolve_module_path("/proj/src/.", "app.util");
    let m1 = format!("KSL1\nentry {p_a}\nroot /proj/src\nfile {h_a} {p_a}\nfile {h_b} {p_b}\n");
    let m2 = format!("KSL2\nentry {p_a}\nmodule app.core {p_a}\nmodule app.util {p_b}\nfile {h_a} {p_a}\nfile {h_b} {p_b}\n");
    let bad = "KSL1\nentry /proj/../evil.kotoba\nfile 0000 /proj/a.kotoba\n";
    let s0 = sha256::sha256_text("");
    let s1 = sha256::sha256_text("abc");
    let s2 = sha256::sha256_text("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq");
    h = hash_str(h, &s0);
    h = hash_str(h, &s1);
    h = hash_str(h, &s2);
    h = hash_str(h, &posix_path::normalize("/a/b/../c/./d/"));
    h = hash_str(h, &posix_path::dirname("/a/b/c.kotoba"));
    h = hash_bool(h, source_path::admit_source(&p_a));
    h = hash_bool(h, source_path::admit_source("/proj/legacy.cljk"));
    h = hash_bool(h, ksl_lock::valid(&m1));
    h = hash_bool(h, ksl_lock::valid(&m2));
    h = hash_bool(h, ksl_lock::valid(bad));
    h = hash_bool(h, ksl_lock::check_text(&m2, &p_a, body_a));
    h = hash_bool(h, ksl_lock::check_text(&m2, &p_b, body_a));
    hash_step(h, ksl_lock::file_count(&m2))
}

fn main() {
    let mut h = 29i64;
    for _ in 0..1000 {
        h = run_once(h);
    }
    println!("{}", h);
}
