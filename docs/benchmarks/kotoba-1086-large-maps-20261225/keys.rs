// the same work with BTreeMap
use std::collections::BTreeMap;
#[inline] fn key(i: i64) -> i64 { KEY }
fn main() {
    let n: i64 = 1_000_000; let mut m: BTreeMap<i64, i64> = BTreeMap::new();
    for i in 0..n { m.insert(key(i), i); }
    let mut s: i64 = 0; for i in 0..n { s += *m.get(&key(i)).unwrap_or(&-1); }
    println!("{} {}", m.len(), s);
}
