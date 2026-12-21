use crate::posix_path;

pub fn retired_source(path: &str) -> bool {
    path.ends_with(".cljk")
        || path.ends_with(".cljc")
        || path.ends_with(".cljs")
        || path.ends_with(".clj")
}

pub fn admit_source(path: &str) -> bool {
    path.ends_with(".kotoba") && !retired_source(path) && posix_path::basename(path).len() > 7
}

pub fn resolve_module_path(root: &str, mod_name: &str) -> String {
    let mut rel = String::with_capacity(mod_name.len() + 7);
    for b in mod_name.bytes() {
        match b {
            b'.' => rel.push('/'),
            b'-' => rel.push('_'),
            _ => rel.push(b as char),
        }
    }
    rel.push_str(".kotoba");
    posix_path::join(root, &rel)
}
