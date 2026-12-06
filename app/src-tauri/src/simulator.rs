//! The iOS Simulator in a box's side panel (design canvas, Views): which
//! device is booted, a frame of its screen, and Home, Screenshot and
//! Rotate. `simctl` gives the device and the frames; Home and Rotate are the
//! Simulator app's own Device menu, which macOS lets ttyl press once it is
//! allowed to control the computer (Accessibility).

use serde::Serialize;
use std::process::Command;

#[derive(Serialize)]
pub struct SimDevice {
    udid: String,
    name: String,
}

fn simctl(args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("xcrun")
        .arg("simctl")
        .args(args)
        .output()
        .map_err(|e| format!("xcrun: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

/// The first booted device in `simctl list devices booted -j`.
fn first_booted(json: &[u8]) -> Option<SimDevice> {
    let v: serde_json::Value = serde_json::from_slice(json).ok()?;
    v.get("devices")?
        .as_object()?
        .values()
        .flat_map(|list| list.as_array().into_iter().flatten())
        .find(|d| d.get("state").and_then(|s| s.as_str()) == Some("Booted"))
        .map(|d| SimDevice {
            udid: d["udid"].as_str().unwrap_or_default().to_string(),
            name: d["name"].as_str().unwrap_or_default().to_string(),
        })
}

/// A udid is hex and dashes; nothing else reaches `simctl`.
fn checked(udid: &str) -> Result<&str, String> {
    if !udid.is_empty() && udid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        Ok(udid)
    } else {
        Err("not a simulator id".into())
    }
}

#[tauri::command]
pub async fn simulator_state() -> Option<SimDevice> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    tauri::async_runtime::spawn_blocking(|| {
        simctl(&["list", "devices", "booted", "-j"])
            .ok()
            .and_then(|out| first_booted(&out))
    })
    .await
    .ok()
    .flatten()
}

fn screenshot(udid: &str, to: &std::path::Path) -> Result<(), String> {
    let path = to.to_string_lossy();
    simctl(&["io", checked(udid)?, "screenshot", "--type=png", &path]).map(|_| ())
}

/// A PNG of the device's screen, straight from `simctl`'s stdout, so two
/// panels asking at once never share a file.
fn frame(udid: &str) -> Result<Vec<u8>, String> {
    simctl(&["io", checked(udid)?, "screenshot", "--type=png", "-"])
}

#[tauri::command]
pub async fn simulator_frame(udid: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || frame(&udid).map(tauri::ipc::Response::new))
        .await
        .map_err(|e| e.to_string())?
}

/// `home`, `rotate` or `screenshot` (saved to the Desktop, as the Simulator app does).
#[tauri::command]
pub async fn simulator_act(udid: String, action: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "screenshot" => {
            let home = std::env::var("HOME").map_err(|e| e.to_string())?;
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or_default();
            screenshot(&udid, &std::path::Path::new(&home).join("Desktop").join(format!("Simulator Screenshot {stamp}.png")))
        }
        "home" | "rotate" => {
            checked(&udid)?;
            let item = if action == "home" { "Home" } else { "Rotate Left" };
            let script = format!(
                "tell application \"Simulator\" to activate\ntell application \"System Events\" to tell process \"Simulator\" to click menu item \"{item}\" of menu \"Device\" of menu bar 1"
            );
            let out = Command::new("osascript").args(["-e", &script]).output().map_err(|e| e.to_string())?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        }
        _ => Err(format!("unknown simulator action `{action}`")),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_booted_device() {
        let json = br#"{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-0":[
            {"udid":"AAAA-1","name":"iPhone 17","state":"Shutdown"},
            {"udid":"BBBB-2","name":"iPhone 17 Pro","state":"Booted"}]}}"#;
        let d = first_booted(json).unwrap();
        assert_eq!(
            (d.udid.as_str(), d.name.as_str()),
            ("BBBB-2", "iPhone 17 Pro")
        );
        assert!(first_booted(br#"{"devices":{}}"#).is_none());
    }

    /// Needs a booted simulator: `cargo test -- --ignored frames_in_parallel`.
    #[test]
    #[ignore]
    fn frames_in_parallel() {
        let out = simctl(&["list", "devices", "booted", "-j"]).unwrap();
        let udid = first_booted(&out).expect("boot a simulator first").udid;
        let grabs: Vec<_> = (0..4)
            .map(|_| {
                let udid = udid.clone();
                std::thread::spawn(move || frame(&udid))
            })
            .collect();
        for g in grabs {
            let png = g.join().unwrap().unwrap();
            assert_eq!(&png[..4], b"\x89PNG");
        }
    }

    #[test]
    fn only_a_udid_reaches_simctl() {
        assert!(checked("0A1B-2C3D").is_ok());
        assert!(checked("booted; rm").is_err());
        assert!(checked("").is_err());
    }
}
