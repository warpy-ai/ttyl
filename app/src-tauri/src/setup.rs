//! First-run setup: the checks behind the onboarding window, the fixes it
//! can apply (installers run visibly in Terminal, the ttyld launch agent,
//! the speech model) and the macOS permissions ttyl uses.
//!
//! ttyl never handles Claude credentials (docs/SPEC.md, rule 2). Sign-in
//! opens Terminal on `claude auth login`, which the owner completes through
//! Anthropic's own flow; afterwards ttyl only asks `claude auth status`.
//!
//! To add a permission (for an integration, text-to-speech, …), add an id to
//! `PERMISSIONS` in app/src/onboarding/steps.ts and a match arm to
//! `permission_status`, `request_permission` and `settings_url` here.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use ttyl_setup::{Auth, Check, Env, Packages, State};

use crate::daemon::{data_dir, Daemon};
use crate::platform::{self, run_in_terminal, Open};

#[derive(Serialize)]
pub struct SetupStatus {
    tools: Vec<Check>,
    /// The ttyld launch agent.
    agent: Check,
    /// ttyld answers on its socket.
    daemon: bool,
    /// The Whisper model for voice input.
    model: Check,
    auth: Auth,
    /// Every coding agent a mate can run on.
    agents: Vec<ttyl_setup::AgentCheck>,
    /// Tailscale, for phone access.
    tailscale: ttyl_setup::TailscaleCheck,
}

fn ttyld_bin() -> Option<PathBuf> {
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.to_path_buf()));
    ttyl_setup::find_ttyld(&Env::current(), beside.as_deref())
}

fn model_check() -> Check {
    let path = crate::voice::model_path(crate::voice::DEFAULT_MODEL);
    let state = if path.is_file() {
        State::Ok
    } else {
        State::Missing
    };
    let mut c = Check::new("model", state);
    c.path = Some(path.display().to_string());
    if !path.is_file() {
        c.detail = Some(
            "About 140 MB, downloaded once. Voice works without the internet after that.".into(),
        );
    }
    c
}

#[tauri::command]
pub async fn setup_status(daemon: tauri::State<'_, Arc<Daemon>>) -> Result<SetupStatus, String> {
    let up = daemon
        .client
        .raw(ttyl_client::Method::GET, "/v1/health", None::<&()>)
        .await
        .is_ok();
    tauri::async_runtime::spawn_blocking(move || {
        let env = Env::current();
        let bin = ttyld_bin();
        SetupStatus {
            tools: ttyl_setup::check_tools(&env),
            agent: ttyl_setup::check_agent(&env, bin.as_deref()),
            daemon: up,
            model: model_check(),
            auth: ttyl_setup::claude_auth(&env),
            agents: ttyl_setup::check_coding_agents(&env),
            tailscale: ttyl_setup::check_tailscale(&env),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Only the Tailscale check, for Settings › Phone (cheaper than the whole
/// setup status, so it can be polled while Tailscale starts).
#[tauri::command]
pub async fn setup_tailscale() -> Result<ttyl_setup::TailscaleCheck, String> {
    tauri::async_runtime::spawn_blocking(|| ttyl_setup::check_tailscale(&Env::current()))
        .await
        .map_err(|e| e.to_string())
}

/// One fix from the setup window:
/// `install:claude|tmux`, `agent`, `model`, `sign-in`, `key-file:<profile>`,
/// `install-agent:<id>`, `login:<id>` (a coding agent's own sign-in), and
/// `tailscale:install` / `tailscale:open`.
#[tauri::command]
pub async fn setup_run(app: AppHandle, action: String) -> Result<(), String> {
    let env = Env::current();
    match action.as_str() {
        // A dev copy on its own ttyld would replace the installed app's
        // launch agent, which has the same label.
        "agent" if crate::daemon::own_socket() => Err(
            "this copy of ttyl runs on its own ttyld (TTYL_SOCKET), not the launch agent".into(),
        ),
        "agent" => {
            let bin =
                ttyld_bin().ok_or("ttyl's background service isn't in this copy of the app")?;
            let log = data_dir().join("ttyld.log");
            // On a first run the app started ttyld itself; launchd takes over.
            let running = app.state::<Arc<Daemon>>().pid().await;
            tauri::async_runtime::spawn_blocking(move || {
                ttyl_setup::install_agent(&env, &bin, &log, running)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "model" => crate::voice::ensure_model(&app, crate::voice::DEFAULT_MODEL)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string()),
        "sign-in" => {
            let claude = env.find("claude").ok_or("Install Claude Code first")?;
            let quoted = format!("'{}'", claude.display().to_string().replace('\'', "'\\''"));
            run_login(
                &env,
                "claude",
                &ttyl_setup::SIGN_IN_COMMAND.replacen("claude", &quoted, 1),
            )
        }
        // Linux: the distro's package, or Tailscale's own script.
        "tailscale:install" if env.packages != Packages::Homebrew => {
            let cmd = ttyl_setup::tailscale_install(env.packages, false)
                .ok_or("Install Tailscale with your system's package manager")?;
            run_in_terminal(&cmd)
        }
        "tailscale:install" => {
            // Homebrew's cask runs Tailscale's own signed installer, visibly in
            // Terminal (it asks for the Mac's password). Without Homebrew the
            // Mac App Store page opens instead.
            if env.find("brew").is_some() {
                run_in_terminal(
                    "brew install --cask tailscale-app && open /Applications/Tailscale.app",
                )
            } else {
                platform::open(Open::Item(ttyl_setup::TAILSCALE_APP_STORE.as_ref()))
            }
        }
        // Tailscale.app signs in from its own window; the command-line
        // install (Homebrew's formula) starts its daemon and runs
        // `tailscale up` visibly in Terminal, which prints a sign-in link.
        "tailscale:open" => match ttyl_setup::find_tailscale(&env) {
            Some(ttyl_setup::TailscaleInstall::App { app, .. }) => {
                platform::open(Open::Item(app.as_os_str()))
            }
            Some(ttyl_setup::TailscaleInstall::Cli { bin }) => {
                run_in_terminal(&ttyl_setup::tailscale_cli_start(&env, &bin))
            }
            None => Err("Tailscale isn't installed".into()),
        },
        other => {
            if let Some(id) = other.strip_prefix("install-agent:") {
                let a = ttyl_setup::coding_agent(id).ok_or("unknown agent")?;
                let cmd = ttyl_setup::agent_install_command(
                    a,
                    env.packages,
                    env.find("brew").is_some(),
                    ttyl_setup::Npm::find(&env),
                )
                .ok_or_else(|| {
                    format!(
                        "Install {} as {} describes for this system",
                        a.label, a.maker
                    )
                })?;
                run_in_terminal(&cmd)
            } else if let Some(id) = other.strip_prefix("login:") {
                let a = ttyl_setup::coding_agent(id).ok_or("unknown agent")?;
                let bin = env
                    .find(a.command)
                    .ok_or_else(|| format!("Install {} first", a.label))?;
                let quoted = format!("'{}'", bin.display().to_string().replace('\'', "'\\''"));
                run_login(&env, a.id, &a.login.replacen(a.command, &quoted, 1))
            } else if let Some(tool) = other.strip_prefix("install:") {
                let brew = env.find("brew").is_some();
                let cmd = ttyl_setup::install_command(tool, env.packages, brew)
                    .ok_or_else(|| format!("Install {tool} with your system's package manager"))?;
                run_in_terminal(&cmd)
            } else if let Some(profile) = other.strip_prefix("key-file:") {
                open_key_file(&app, profile).await
            } else {
                Err(format!("unknown setup action {other}"))
            }
        }
    }
}

/// Run the provider's own login. The bundled CLI signals completion from
/// the terminal even if the onboarding window closed in the meantime.
fn run_login(env: &Env, agent: &str, command: &str) -> Result<(), String> {
    let ttyl = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.parent()
                .and_then(|dir| ttyl_setup::program_in(dir, "ttyl"))
        })
        .or_else(|| env.find("ttyl"));
    let Some(ttyl) = ttyl else {
        return run_in_terminal(command);
    };
    let quote =
        |path: &std::path::Path| format!("'{}'", path.display().to_string().replace('\'', "'\\''"));
    run_in_terminal(&format!(
        "{command} && {} --socket {} agent-connection {agent}",
        quote(&ttyl),
        quote(&crate::daemon::socket_path()),
    ))
}

/// API-key mode: creates the profile's owner-only `.env` with a placeholder
/// line if it's missing and opens it in TextEdit. The owner pastes the key;
/// ttyl never reads it.
async fn open_key_file(app: &AppHandle, profile: &str) -> Result<(), String> {
    #[derive(serde::Deserialize)]
    struct P {
        name: String,
        key_file: Option<String>,
    }
    let daemon = app.state::<Arc<Daemon>>();
    let profiles: Vec<P> = daemon
        .client
        .get("/v1/profiles")
        .await
        .map_err(|e| e.to_string())?;
    let file = profiles
        .into_iter()
        .find(|p| p.name == profile)
        .and_then(|p| p.key_file)
        .ok_or("switch the profile to API-key mode first")?;
    let path = PathBuf::from(&file);
    if !path.exists() {
        std::fs::write(
            &path,
            "# Paste your Anthropic Console API key after the = sign, then save.\n# Only you can read this file. ttyl never reads or stores the key.\nANTHROPIC_API_KEY=\n",
        )
        .map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    platform::open(Open::Edit(&path))
}

// ---- permissions ----------------------------------------------------------

/// `granted`, `denied`, `not_determined`, `restricted`, `unknown`, or
/// `not_applicable` where the system has nothing to grant (setup hides it).
#[tauri::command]
pub async fn permission_status(id: String) -> String {
    tauri::async_runtime::spawn_blocking(move || status_of(&id))
        .await
        .unwrap_or_else(|_| "unknown".into())
}

fn status_of(id: &str) -> String {
    match id {
        "microphone" => mac::microphone(),
        "input-monitoring" => mac::input_monitoring(false),
        "screen-recording" => mac::screen_recording(false),
        "terminal" => mac::automate_terminal(false),
        // The notification plugin reports "granted" on every desktop, so the
        // only honest answer is a test notification the owner looks for.
        _ => "unknown",
    }
    .to_owned()
}

/// Shows the system prompt where macOS has one, and returns the new status.
#[tauri::command]
pub async fn request_permission(app: AppHandle, id: String) -> Result<String, String> {
    match id.as_str() {
        "microphone" => {
            // Opening the microphone is what makes macOS ask.
            tauri::async_runtime::spawn_blocking(touch_microphone)
                .await
                .map_err(|e| e.to_string())??;
        }
        "input-monitoring" => {
            mac::input_monitoring(true);
        }
        "screen-recording" => {
            mac::screen_recording(true);
        }
        "terminal" => {
            mac::start_terminal();
            tokio::time::sleep(Duration::from_millis(800)).await;
            let s = tauri::async_runtime::spawn_blocking(|| mac::automate_terminal(true))
                .await
                .map_err(|e| e.to_string())?;
            return Ok(s.to_owned());
        }
        "notifications" => {
            use tauri_plugin_notification::NotificationExt;
            app.notification()
                .builder()
                .title("ttyl")
                .body(ttyl_api::i18n::tr("This is how your mates will reach you."))
                .show()
                .map_err(|e| e.to_string())?;
        }
        other => return Err(format!("unknown permission {other}")),
    }
    Ok(status_of(&id))
}

fn settings_url(id: &str) -> Option<&'static str> {
    Some(match id {
        "microphone" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        }
        "input-monitoring" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"
        }
        "screen-recording" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
        }
        "terminal" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
        "notifications" => "x-apple.systempreferences:com.apple.preference.notifications",
        _ => return None,
    })
}

/// Opens the right pane of System Settings.
#[tauri::command]
pub fn open_permission_settings(id: String) -> Result<(), String> {
    let url = settings_url(&id).ok_or("no settings pane for that")?;
    platform::open(Open::Item(url.as_ref()))
}

/// Opens the default input for a moment, which triggers the microphone
/// prompt the first time. Nothing is recorded.
fn touch_microphone() -> Result<(), String> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("no microphone found")?;
    let config = device.default_input_config().map_err(|e| e.to_string())?;
    let stream = device
        .build_input_stream_raw(
            config.config(),
            config.sample_format(),
            |_data: &cpal::Data, _: &cpal::InputCallbackInfo| {},
            |e| eprintln!("ttyl: microphone error: {e}"),
            None,
        )
        .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    // macOS shows its prompt while the stream starts; give it a moment.
    std::thread::sleep(Duration::from_millis(400));
    drop(stream);
    Ok(())
}

// ---- first run ------------------------------------------------------------

#[tauri::command]
pub fn setup_finish() -> Result<(), String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    ttyl_setup::mark_onboarded(&data_dir(), now).map_err(|e| e.to_string())?;
    Ok(())
}

/// Setup was never finished: the window opens on it.
#[tauri::command]
pub fn setup_needed() -> bool {
    !ttyl_setup::onboarded(&data_dir())
}

#[cfg(target_os = "macos")]
mod mac {
    //! Permission status through the system frameworks directly: a handful
    //! of C calls, so no Objective-C bindings crate is needed.
    use std::ffi::{c_char, c_void};

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {
        static AVMediaTypeAudio: *const c_void;
    }

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightListenEventAccess() -> bool;
        fn CGRequestListenEventAccess() -> bool;
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    /// Big enough for `AEDesc` with or without its 2-byte packing; only the
    /// system reads the fields.
    #[repr(C)]
    #[allow(dead_code)]
    struct AEDesc {
        descriptor_type: u32,
        data_handle: *mut c_void,
    }

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn AECreateDesc(
            type_code: u32,
            data: *const c_void,
            size: isize,
            result: *mut AEDesc,
        ) -> i16;
        fn AEDisposeDesc(desc: *mut AEDesc) -> i16;
        fn AEDeterminePermissionToAutomateTarget(
            target: *const AEDesc,
            event_class: u32,
            event_id: u32,
            ask_user_if_needed: u8,
        ) -> i32;
    }

    /// `[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]`.
    pub fn microphone() -> &'static str {
        type StatusFn = unsafe extern "C" fn(*mut c_void, *mut c_void, *const c_void) -> isize;
        // SAFETY: a class method taking one object and returning NSInteger,
        // called through objc_msgSend with its real signature.
        let status = unsafe {
            let class = objc_getClass(c"AVCaptureDevice".as_ptr());
            if class.is_null() {
                return "unknown";
            }
            let sel = sel_registerName(c"authorizationStatusForMediaType:".as_ptr());
            let send = std::mem::transmute::<unsafe extern "C" fn(), StatusFn>(objc_msgSend);
            send(class, sel, AVMediaTypeAudio)
        };
        match status {
            0 => "not_determined",
            1 => "restricted",
            2 => "denied",
            3 => "granted",
            _ => "unknown",
        }
    }

    /// Input Monitoring, for keys a global shortcut can't register (Fn).
    pub fn input_monitoring(ask: bool) -> &'static str {
        // SAFETY: plain C calls with no arguments.
        let ok = unsafe {
            if ask {
                CGRequestListenEventAccess()
            } else {
                CGPreflightListenEventAccess()
            }
        };
        if ok {
            "granted"
        } else if ask {
            "denied"
        } else {
            "not_determined"
        }
    }

    /// Screen Recording, for snapshots (both ⇧). macOS only says yes or not
    /// yet; a request after a refusal opens no prompt.
    pub fn screen_recording(ask: bool) -> &'static str {
        // SAFETY: plain C calls with no arguments.
        let ok = unsafe {
            if ask {
                CGRequestScreenCaptureAccess()
            } else {
                CGPreflightScreenCaptureAccess()
            }
        };
        if ok {
            "granted"
        } else if ask {
            "denied"
        } else {
            "not_determined"
        }
    }

    /// Starts Terminal in the background: macOS can only ask about an app
    /// that is running.
    pub fn start_terminal() {
        let _ = std::process::Command::new("open")
            .args(["-g", "-a", "Terminal"])
            .status();
    }

    /// Permission to tell Terminal to open a window (sign-in, installs and a
    /// new mate's channel prompt all open there).
    pub fn automate_terminal(ask: bool) -> &'static str {
        const TYPE_BUNDLE_ID: u32 = u32::from_be_bytes(*b"bund");
        const WILDCARD: u32 = u32::from_be_bytes(*b"****");
        let bundle = b"com.apple.Terminal";
        let mut desc = AEDesc {
            descriptor_type: 0,
            data_handle: std::ptr::null_mut(),
        };
        // SAFETY: desc is a valid out-pointer, disposed below.
        let status = unsafe {
            if AECreateDesc(
                TYPE_BUNDLE_ID,
                bundle.as_ptr().cast(),
                bundle.len() as isize,
                &mut desc,
            ) != 0
            {
                return "unknown";
            }
            let s = AEDeterminePermissionToAutomateTarget(&desc, WILDCARD, WILDCARD, ask as u8);
            AEDisposeDesc(&mut desc);
            s
        };
        match status {
            0 => "granted",
            -1743 => "denied",
            -1744 => "not_determined",
            // -600: Terminal isn't running, so macOS can't say yet.
            _ => "unknown",
        }
    }
}

/// These are macOS's privacy switches. Linux has none of them: the
/// microphone, keys and screen need no grant, and a terminal opens without
/// asking.
#[cfg(not(target_os = "macos"))]
mod mac {
    pub fn microphone() -> &'static str {
        "not_applicable"
    }
    pub fn input_monitoring(_ask: bool) -> &'static str {
        "not_applicable"
    }
    pub fn screen_recording(_ask: bool) -> &'static str {
        "not_applicable"
    }
    pub fn start_terminal() {}
    pub fn automate_terminal(_ask: bool) -> &'static str {
        "not_applicable"
    }
}

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    #[test]
    fn only_macos_has_privacy_switches_to_grant() {
        for id in [
            "microphone",
            "input-monitoring",
            "screen-recording",
            "terminal",
        ] {
            assert_eq!(super::status_of(id), "not_applicable", "{id}");
        }
        // A test notification is still how setup checks Notifications.
        assert_eq!(super::status_of("notifications"), "unknown");
    }
}
