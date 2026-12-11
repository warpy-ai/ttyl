use super::*;
use ttyl_api::api::UsageWindow;

#[test]
fn reads_load_on_linux_and_macos() {
    assert_eq!(
        parse_loadavg("0.52 0.58 0.59 1/389 12345\n"),
        Some([0.52, 0.58, 0.59])
    );
    assert_eq!(
        parse_loadavg("{ 1.92 2.07 2.23 }\n"),
        Some([1.92, 2.07, 2.23])
    );
    assert_eq!(parse_loadavg("{ 1.92 }"), None);
    assert_eq!(parse_loadavg(""), None);
}

#[test]
fn reads_this_machines_memory() {
    let m = memory();
    if cfg!(any(target_os = "macos", target_os = "linux")) {
        let (free, total) = (m.free.unwrap(), m.total.unwrap());
        assert!(0 < free && free <= total, "{free} free of {total}");
    }
    if cfg!(target_os = "macos") {
        assert!(m.pressure.is_some());
    }
}

#[test]
fn reads_macos_pressure_levels() {
    assert_eq!(parse_pressure(1), Some(Pressure::Normal));
    assert_eq!(parse_pressure(2), Some(Pressure::Warning));
    assert_eq!(parse_pressure(4), Some(Pressure::Critical));
    assert_eq!(parse_pressure(0), None);
}

#[test]
fn reads_meminfo() {
    let out =
        "MemTotal:       16303540 kB\nMemFree:         1000000 kB\nMemAvailable:    8000000 kB\n";
    assert_eq!(
        parse_meminfo(out),
        (Some(8_000_000 * 1024), Some(16_303_540 * 1024))
    );
    assert_eq!(parse_meminfo(""), (None, None));
}

#[test]
fn reads_power_source() {
    assert_eq!(
        parse_pmset(
            "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging"
        ),
        Some(true)
    );
    assert_eq!(parse_pmset("Now drawing from 'AC Power'\n"), Some(false));
    assert_eq!(parse_pmset(""), None);
}

#[test]
fn reads_idle_time() {
    let ioreg = r#"    | |   "HIDIdleTime" = 125000000000
    | |   "HIDSomethingElse" = 3"#;
    assert_eq!(parse_hid_idle(ioreg), Some(125));
    assert_eq!(parse_hid_idle("nothing"), None);

    let now = 1_000_000_000; // ms
    assert_eq!(
        parse_logind_idle("IdleHint=no\nIdleSinceHint=0\n", now),
        Some(0)
    );
    let since_us = (now - 90_000) * 1000;
    assert_eq!(
        parse_logind_idle(&format!("IdleHint=yes\nIdleSinceHint={since_us}\n"), now),
        Some(90)
    );
    assert_eq!(
        parse_logind_idle("IdleHint=yes\nIdleSinceHint=0\n", now),
        None
    );
    assert_eq!(parse_logind_idle("", now), None);
}

#[test]
fn reads_linux_batteries() {
    let dir = tempfile::tempdir().unwrap();
    let supply = |name: &str, files: &[(&str, &str)]| {
        let d = dir.path().join(name);
        std::fs::create_dir_all(&d).unwrap();
        for (f, v) in files {
            std::fs::write(d.join(f), format!("{v}\n")).unwrap();
        }
    };
    // A desktop: no battery.
    assert_eq!(linux_on_battery(dir.path()), None);
    supply("BAT0", &[("type", "Battery"), ("status", "Discharging")]);
    assert_eq!(linux_on_battery(dir.path()), Some(true));
    supply("AC", &[("type", "Mains"), ("online", "1")]);
    assert_eq!(linux_on_battery(dir.path()), Some(false));
    assert_eq!(linux_on_battery(&dir.path().join("missing")), None);
}

#[test]
fn lends_by_mode() {
    assert!(lending(HostMode::Always, None));
    assert!(!lending(HostMode::Manual, Some(99_999)));
    assert!(!lending(HostMode::WhenIdle, None));
    assert!(!lending(HostMode::WhenIdle, Some(IDLE_AFTER_SECS - 1)));
    assert!(lending(HostMode::WhenIdle, Some(IDLE_AFTER_SECS)));
}

fn check(id: &str, installed: State, signed_in: State) -> AgentCheck {
    AgentCheck {
        id: id.into(),
        label: id.into(),
        maker: "m".into(),
        installed,
        path: None,
        signed_in,
        method: None,
        detail: None,
        install: None,
        login: String::new(),
    }
}

#[test]
fn agents_carry_sign_in_and_claudes_limit() {
    let usage = UsageView {
        windows: vec![
            UsageWindow {
                kind: "five_hour".into(),
                status: LimitStatus::Limited,
                used: Some(100.0),
                resets_at: Some(5),
                updated_at: 1,
            },
            UsageWindow {
                kind: "seven_day".into(),
                status: LimitStatus::Warning,
                used: Some(80.0),
                resets_at: Some(9),
                updated_at: 1,
            },
        ],
        limited_until: Some(5),
    };
    let out = agents(
        &[
            check("claude", State::Ok, State::Ok),
            check("codex", State::Ok, State::Missing),
            check("gemini", State::Missing, State::Missing),
            check("opencode", State::Ok, State::Unknown),
        ],
        &usage,
    );
    assert_eq!(out[0].signed_in, Some(true));
    assert_eq!(out[0].limit, Some(LimitStatus::Limited));
    assert_eq!(out[0].limited_until, Some(5));
    assert_eq!(out[1].signed_in, Some(false));
    assert_eq!(out[1].limit, None);
    assert!(!out[2].installed);
    assert_eq!(out[2].signed_in, Some(false));
    assert_eq!(out[3].signed_in, None);
}

#[test]
fn settings_default_and_load() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(Settings::load(dir.path()), Settings::default());
    std::fs::write(dir.path().join(FILE), r#"{"mode":"when_idle"}"#).unwrap();
    let s = Settings::load(dir.path());
    assert_eq!(s.mode, HostMode::WhenIdle);
    assert_eq!(s.max_mates, DEFAULT_MAX_MATES);
}

#[test]
fn sampling_this_machine_gives_cores() {
    let s = sample();
    assert!(s.cpu_cores >= 1);
    if let Some(l) = s.load_avg {
        assert!(l.iter().all(|x| *x >= 0.0));
    }
    if let (Some(f), Some(t)) = (s.mem_free, s.mem_total) {
        assert!(f <= t, "{f} free of {t}");
    }
}

#[test]
fn a_spare_worker_waits_for_power_and_memory() {
    const GIB: u64 = 1 << 30;
    let sys = |free, total, battery| Sys {
        mem_free: free,
        mem_total: total,
        on_battery: battery,
        ..Sys::default()
    };
    assert!(spare_ok(&sys(Some(6 * GIB), Some(16 * GIB), Some(false))));
    // On battery.
    assert!(!spare_ok(&sys(Some(6 * GIB), Some(16 * GIB), Some(true))));
    // Under a tenth free, or under a gibibyte.
    assert!(!spare_ok(&sys(Some(GIB + 1), Some(32 * GIB), Some(false))));
    assert!(!spare_ok(&sys(Some(GIB / 2), Some(4 * GIB), Some(false))));
    // What the OS can't say is no reason to refuse.
    assert!(spare_ok(&sys(None, None, None)));
    // Plenty free, but macOS says memory is pressed.
    for pressure in [Pressure::Warning, Pressure::Critical] {
        let pressed = Sys {
            mem_pressure: Some(pressure),
            ..sys(Some(6 * GIB), Some(16 * GIB), Some(false))
        };
        assert!(!spare_ok(&pressed), "{pressure:?}");
    }
}
