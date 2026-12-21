const K: [u32; 64] = [
    1116352408, 1899447441, 3049323471, 3921009573, 961987163, 1508970993, 2453635748, 2870763221,
    3624381080, 310598401, 607225278, 1426881987, 1925078388, 2162078206, 2614888103, 3248222580,
    3835390401, 4022224774, 264347078, 604807628, 770255983, 1249150122, 1555081692, 1996064986,
    2554220882, 2821834349, 2952996808, 3210313671, 3336571891, 3584528711, 113926993, 338241895,
    666307205, 773529912, 1294757372, 1396182291, 1695183700, 1986661051, 2177026350, 2456956037,
    2730485921, 2820302411, 3259730800, 3345764771, 3516065817, 3600352804, 4094571909, 275423344,
    430227734, 506948616, 659060556, 883997877, 958139571, 1322822218, 1537002063, 1747873779,
    1955562222, 2024104815, 2227730452, 2361852424, 2428436474, 2756734187, 3204031479, 3329325298,
];

#[inline]
fn msg_byte(bs: &[u8], idx: usize, total: usize) -> u8 {
    let len = bs.len();
    if idx < len {
        bs[idx]
    } else if idx == len {
        128
    } else if idx < total - 8 {
        0
    } else {
        (((len as u64) * 8) >> (((total - 1) - idx) * 8)) as u8
    }
}

pub fn sha256_text(text: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let bs = text.as_bytes();
    let total = ((bs.len() + 72) / 64) * 64;
    let mut state: [u32; 8] = [
        1779033703, 3144134277, 1013904242, 2773480762,
        1359893119, 2600822924, 528734635, 1541459225,
    ];
    let mut start = 0;
    while start < total {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let p = start + i * 4;
            w[i] = ((msg_byte(bs, p, total) as u32) << 24)
                | ((msg_byte(bs, p + 1, total) as u32) << 16)
                | ((msg_byte(bs, p + 2, total) as u32) << 8)
                | (msg_byte(bs, p + 3, total) as u32);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h) = (
            state[0], state[1], state[2], state[3], state[4], state[5], state[6], state[7],
        );
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            h = g; g = f; f = e; e = d.wrapping_add(t1);
            d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
        start += 64;
    }
    let mut out = String::with_capacity(64);
    for &word in &state {
        for j in 0..8 {
            out.push(HEX[((word >> ((7 - j) * 4)) & 15) as usize] as char);
        }
    }
    out
}
