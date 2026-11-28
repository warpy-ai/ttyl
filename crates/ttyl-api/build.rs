//! Fingerprints the wire types (`TTYL_API_SCHEMA`), so the app can tell a
//! ttyld built from other sources than itself, even when nobody bumped
//! `API_LEVEL`.

use std::path::Path;

const WIRE: &[&str] = &["src/api.rs", "src/channel.rs", "src/status.rs"];

fn main() {
    // FNV-1a: stable across builds and toolchains, unlike std's hasher.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for f in WIRE {
        println!("cargo:rerun-if-changed={f}");
        let text = std::fs::read_to_string(Path::new(f)).unwrap_or_default();
        for b in text.replace('\r', "").bytes().chain(std::iter::once(0)) {
            h ^= u64::from(b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    println!("cargo:rustc-env=TTYL_API_SCHEMA={h:016x}");
}
