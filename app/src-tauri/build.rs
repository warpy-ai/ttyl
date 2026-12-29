fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        swift();
    }
    tauri_build::build()
}

/// Compiles the Mac's settings window (swift/Settings.swift) into the app.
fn swift() {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    const SOURCE: &str = "swift/Settings.swift";
    println!("cargo:rerun-if-changed={SOURCE}");
    println!("cargo:rerun-if-env-changed=DEVELOPER_DIR");
    println!("cargo:rerun-if-env-changed=SDKROOT");

    let xcrun = |args: &[&str]| {
        let out = Command::new("xcrun")
            .args(args)
            .output()
            .expect("run xcrun");
        assert!(
            out.status.success(),
            "xcrun {args:?} failed; install Xcode or its command line tools: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    let env = |name: &str| std::env::var(name).unwrap();
    let arch = match env("CARGO_CFG_TARGET_ARCH").as_str() {
        "aarch64" => "arm64".to_owned(),
        other => other.to_owned(),
    };
    let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
    let swiftc = xcrun(&["--sdk", "macosx", "--find", "swiftc"]);
    let out = PathBuf::from(env("OUT_DIR"));

    let mut build = Command::new(&swiftc);
    build
        .args(["-emit-library", "-static", "-parse-as-library"])
        .args(["-swift-version", "5", "-module-name", "TtylSettings"])
        // tauri.conf.json, minimumSystemVersion.
        .args(["-target", &format!("{arch}-apple-macosx13.0")])
        .args(["-sdk", &sdk])
        .arg("-o")
        .arg(out.join("libttyl_settings.a"))
        .arg(SOURCE);
    if env("PROFILE") == "release" {
        build.arg("-O");
    }
    assert!(
        build.status().expect("run swiftc").success(),
        "swiftc could not compile {SOURCE}"
    );

    let toolchain = Path::new(&swiftc).parent().and_then(Path::parent).unwrap();
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    println!(
        "cargo:rustc-link-search=native={}/lib/swift/macosx",
        toolchain.display()
    );
    println!("cargo:rustc-link-lib=static=ttyl_settings");
    // Swift's own libraries come with macOS.
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}
