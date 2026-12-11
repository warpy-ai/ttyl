//! Voice output: mates reading their replies aloud (docs/DESIGN.md,
//! "Voice output").
//!
//! Mac voices go through `say`, so nothing leaves the machine. OpenAI and
//! ElevenLabs are opt-in: their keys live in the login Keychain and are never
//! shown to the UI, and the reply text is sent to that provider. One thing is
//! spoken at a time, in order; push-to-talk or "Stop speaking" cuts it off,
//! and open mic ignores the speakers while a mate talks.

use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use ttyl_api::api::{MateView, MessageView};
use ttyl_desk::speech::{self as rules, Provider, Reply, SpeechPrefs};

/// Open mic stays deaf this long after a mate stops talking, for the
/// room's echo.
const ECHO_TAIL_MS: i64 = 600;
/// Owner messages sent by voice that are remembered for talking back.
const VOICED_KEEP: usize = 64;

static SPEAKING: AtomicBool = AtomicBool::new(false);
static QUIET_UNTIL: AtomicI64 = AtomicI64::new(0);

/// True while a mate is talking, and briefly after.
pub fn mic_should_ignore() -> bool {
    SPEAKING.load(Ordering::SeqCst) || now_ms() < QUIET_UNTIL.load(Ordering::SeqCst)
}

struct Item {
    mate_id: Option<String>,
    text: String,
    provider: Provider,
    voice: Option<String>,
    rate: u32,
}

/// Sent to every window on `ttyl://speech`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SpeechEvent {
    /// `mate_id` is the mate talking, or none for a preview.
    Speaking {
        mate_id: Option<String>,
    },
    Idle,
    Prefs {
        prefs: SpeechPrefs,
    },
    Error {
        message: String,
    },
}

#[derive(Default)]
pub struct Speech {
    prefs: Mutex<SpeechPrefs>,
    queue: Mutex<VecDeque<Item>>,
    current: Mutex<Option<Child>>,
    voiced: Mutex<VecDeque<String>>,
    /// Ranked Mac voices, read once from `say -v ?`.
    system_voices: Mutex<Option<Vec<String>>>,
    elevenlabs_voices: Mutex<Option<Vec<VoiceOption>>>,
    worker: AtomicBool,
    /// Bumped by `stop`, so the worker drops what it was doing.
    generation: AtomicU64,
}

#[derive(Debug, Clone, Serialize)]
pub struct VoiceOption {
    pub id: String,
    pub name: String,
}

fn prefs_path() -> PathBuf {
    crate::daemon::data_dir().join("speech.json")
}

impl Speech {
    pub fn load() -> Self {
        let prefs = std::fs::read(prefs_path())
            .ok()
            .and_then(|b| serde_json::from_slice::<SpeechPrefs>(&b).ok())
            .unwrap_or_default()
            .clamped();
        Self {
            prefs: Mutex::new(prefs),
            ..Default::default()
        }
    }

    pub fn prefs(&self) -> SpeechPrefs {
        self.prefs.lock().unwrap().clone()
    }
}

fn emit(app: &AppHandle, ev: SpeechEvent) {
    let _ = app.emit("ttyl://speech", ev);
}

// ---- deciding what to say -------------------------------------------------

/// Called for every mate reply. Queues it if the mode says so.
pub fn on_reply(app: &AppHandle, m: &MessageView, mate: Option<&MateView>, routine: bool) {
    let speech = app.state::<Speech>();
    let prefs = speech.prefs();
    let to_voice = m
        .reply_to
        .as_ref()
        .is_some_and(|r| speech.voiced.lock().unwrap().contains(r));
    if crate::voice::screen_locked() {
        return;
    }
    let several = app.state::<std::sync::Arc<crate::Daemon>>().open_count() > 1;
    let speaker = mate
        .filter(|_| several || m.group.is_some())
        .map(|c| rules::speaker_name(c.name.as_deref(), c.number));
    let reply = Reply {
        text: &m.text,
        speak: m.speak.as_deref(),
        to_voice,
        routine,
    };
    if let Some(text) = rules::utterance(prefs.mode, reply, speaker.as_deref()) {
        enqueue(app, Some(m.mate_id.clone()), mate, text);
    }
}

fn enqueue(app: &AppHandle, mate_id: Option<String>, mate: Option<&MateView>, text: String) {
    let speech = app.state::<Speech>();
    let prefs = speech.prefs();
    let voice = match mate {
        Some(c) => voice_for(app, &prefs, c.name.as_deref(), c.slot),
        None => voice_for(app, &prefs, None, 0),
    };
    speech.queue.lock().unwrap().push_back(Item {
        mate_id,
        text,
        provider: prefs.provider,
        voice,
        rate: prefs.rate,
    });
    start_worker(app);
}

fn voice_for(
    app: &AppHandle,
    prefs: &SpeechPrefs,
    name: Option<&str>,
    slot: u32,
) -> Option<String> {
    let available: Vec<String> = match prefs.provider {
        Provider::System => system_voices(app),
        Provider::Openai => rules::OPENAI_VOICES.iter().map(|s| s.to_string()).collect(),
        Provider::Elevenlabs => app
            .state::<Speech>()
            .elevenlabs_voices
            .lock()
            .unwrap()
            .as_ref()
            .map(|v| v.iter().map(|o| o.id.clone()).collect())
            .unwrap_or_default(),
    };
    let chosen = prefs.voice_for(name, slot, &available);
    // ElevenLabs voices are listed lazily; a chosen id is still good.
    if chosen.is_none() && prefs.provider == Provider::Elevenlabs {
        let key = rules::voice_key(name, slot);
        return prefs
            .voices
            .get(&key)
            .and_then(|v| rules::parse_choice(v))
            .filter(|(p, _)| *p == Provider::Elevenlabs)
            .map(|(_, v)| v.to_owned());
    }
    chosen
}

fn system_voices(app: &AppHandle) -> Vec<String> {
    let speech = app.state::<Speech>();
    if let Some(v) = speech.system_voices.lock().unwrap().clone() {
        return v;
    }
    let out = Command::new("say")
        .args(["-v", "?"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let lang = std::env::var("LANG")
        .ok()
        .and_then(|l| l.get(..2).map(str::to_owned))
        .filter(|l| l.chars().all(|c| c.is_ascii_lowercase()))
        .unwrap_or_else(|| "en".into());
    let ranked = rules::rank_system_voices(&rules::parse_say_voices(&out), &lang);
    if !ranked.is_empty() {
        *speech.system_voices.lock().unwrap() = Some(ranked.clone());
    }
    ranked
}

// ---- speaking ---------------------------------------------------------------

fn start_worker(app: &AppHandle) {
    let speech = app.state::<Speech>();
    if speech.worker.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            let speech = app.state::<Speech>();
            let next = speech.queue.lock().unwrap().pop_front();
            let Some(item) = next else {
                speech.worker.store(false, Ordering::SeqCst);
                // Something may have been queued between the pop and the store.
                if speech.queue.lock().unwrap().is_empty()
                    || speech.worker.swap(true, Ordering::SeqCst)
                {
                    break;
                }
                continue;
            };
            let gen = speech.generation.load(Ordering::SeqCst);
            SPEAKING.store(true, Ordering::SeqCst);
            emit(
                &app,
                SpeechEvent::Speaking {
                    mate_id: item.mate_id.clone(),
                },
            );
            if let Err(message) = speak(&app, &item, gen) {
                emit(&app, SpeechEvent::Error { message });
            }
            QUIET_UNTIL.store(now_ms() + ECHO_TAIL_MS, Ordering::SeqCst);
            SPEAKING.store(false, Ordering::SeqCst);
        }
        emit(&app, SpeechEvent::Idle);
    });
}

fn speak(app: &AppHandle, item: &Item, gen: u64) -> Result<(), String> {
    match item.provider {
        Provider::System => say(app, item, gen),
        cloud => match cloud_audio(app, cloud, item) {
            Ok(path) => {
                let out = play(app, Command::new("afplay").arg(&path), None, gen);
                let _ = std::fs::remove_file(&path);
                out
            }
            Err(e) => {
                // Still say it, in a Mac voice, and say why once.
                let fallback = Item {
                    mate_id: item.mate_id.clone(),
                    text: item.text.clone(),
                    provider: Provider::System,
                    voice: None,
                    rate: item.rate,
                };
                let _ = say(app, &fallback, gen);
                Err(e)
            }
        },
    }
}

fn say(app: &AppHandle, item: &Item, gen: u64) -> Result<(), String> {
    let mut cmd = Command::new("say");
    if let Some(v) = item
        .voice
        .as_deref()
        .filter(|_| item.provider == Provider::System)
    {
        cmd.args(["-v", v]);
    }
    cmd.args(["-r", &item.rate.to_string(), "-f", "-"]);
    // The text goes in on stdin, so nothing in it is read as a flag.
    play(app, &mut cmd, Some(&item.text), gen)
}

fn play(app: &AppHandle, cmd: &mut Command, stdin: Option<&str>, gen: u64) -> Result<(), String> {
    let speech = app.state::<Speech>();
    if speech.generation.load(Ordering::SeqCst) != gen {
        return Ok(());
    }
    cmd.stdin(if stdin.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("can't play speech: {e}"))?;
    if let (Some(text), Some(mut pipe)) = (stdin, child.stdin.take()) {
        let _ = pipe.write_all(text.as_bytes());
    }
    *speech.current.lock().unwrap() = Some(child);
    loop {
        std::thread::sleep(Duration::from_millis(50));
        let mut cur = speech.current.lock().unwrap();
        let Some(child) = cur.as_mut() else {
            return Ok(());
        };
        if speech.generation.load(Ordering::SeqCst) != gen {
            let _ = child.kill();
            let _ = child.wait();
            *cur = None;
            return Ok(());
        }
        match child.try_wait() {
            Ok(Some(_)) | Err(_) => {
                *cur = None;
                return Ok(());
            }
            Ok(None) => {}
        }
    }
}

/// Stops the current speech and drops everything queued.
pub fn stop(app: &AppHandle) {
    let speech = app.state::<Speech>();
    speech.generation.fetch_add(1, Ordering::SeqCst);
    speech.queue.lock().unwrap().clear();
    if let Some(mut child) = speech.current.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    SPEAKING.store(false, Ordering::SeqCst);
}

// ---- cloud voices -----------------------------------------------------------

fn cloud_audio(app: &AppHandle, provider: Provider, item: &Item) -> Result<PathBuf, String> {
    let key = key_get(provider).ok_or_else(|| {
        format!(
            "No {} key in the Keychain; using a Mac voice. Add one in Voice settings.",
            provider_label(provider)
        )
    })?;
    let client = reqwest::Client::new();
    let req = match provider {
        Provider::Openai => client
            .post("https://api.openai.com/v1/audio/speech")
            .bearer_auth(&key)
            .header("content-type", "application/json")
            .body(
                serde_json::json!({
                    "model": "gpt-4o-mini-tts",
                    "voice": item.voice.as_deref().unwrap_or("nova"),
                    "input": item.text,
                    "response_format": "mp3",
                })
                .to_string(),
            ),
        Provider::Elevenlabs => {
            let voice = item
                .voice
                .clone()
                .or_else(|| {
                    elevenlabs_list(app)
                        .ok()
                        .and_then(|v| v.first().map(|o| o.id.clone()))
                })
                .ok_or("ElevenLabs has no voices on this account")?;
            client
                .post(format!(
                    "https://api.elevenlabs.io/v1/text-to-speech/{}?output_format=mp3_44100_128",
                    urlencode(&voice)
                ))
                .header("xi-api-key", &key)
                .header("content-type", "application/json")
                .body(
                    serde_json::json!({ "text": item.text, "model_id": "eleven_flash_v2_5" })
                        .to_string(),
                )
        }
        Provider::System => unreachable!("Mac voices don't download audio"),
    };
    let bytes = tauri::async_runtime::block_on(async move {
        let res = req
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = res.status();
        if !status.is_success() {
            return Err(format!("{} said {status}", provider_label(provider)));
        }
        res.bytes().await.map_err(|e| e.to_string())
    })?;
    let path = std::env::temp_dir().join(format!(
        "ttyl-speech-{}-{}.mp3",
        std::process::id(),
        now_ms()
    ));
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

fn elevenlabs_list(app: &AppHandle) -> Result<Vec<VoiceOption>, String> {
    if let Some(v) = app
        .state::<Speech>()
        .elevenlabs_voices
        .lock()
        .unwrap()
        .clone()
    {
        return Ok(v);
    }
    tauri::async_runtime::block_on(elevenlabs_fetch(app.clone()))
}

async fn elevenlabs_fetch(app: AppHandle) -> Result<Vec<VoiceOption>, String> {
    let key = tauri::async_runtime::spawn_blocking(|| key_get(Provider::Elevenlabs))
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Add an ElevenLabs key first")?;
    let res = reqwest::Client::new()
        .get("https://api.elevenlabs.io/v1/voices")
        .header("xi-api-key", key)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("ElevenLabs said {}", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    let body: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let list: Vec<VoiceOption> = body["voices"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| {
                    Some(VoiceOption {
                        id: v["voice_id"].as_str()?.to_owned(),
                        name: v["name"].as_str().unwrap_or("voice").to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    *app.state::<Speech>().elevenlabs_voices.lock().unwrap() = Some(list.clone());
    Ok(list)
}

fn provider_label(p: Provider) -> &'static str {
    match p {
        Provider::System => "Mac voices",
        Provider::Openai => "OpenAI",
        Provider::Elevenlabs => "ElevenLabs",
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---- keys in the Keychain ----------------------------------------------------

fn key_service(p: Provider) -> String {
    format!("ttyl speech ({})", p.id())
}

/// Only macOS has the `security` command these keys are stored with; on
/// other systems saving a key says so, and reading one finds none.
fn keychain_supported(os: &str) -> bool {
    os == "macos"
}

fn key_get(p: Provider) -> Option<String> {
    if !keychain_supported(std::env::consts::OS) {
        return None;
    }
    keychain_read("ttyl", &key_service(p))
}

fn keychain_read(account: &str, service: &str) -> Option<String> {
    let out = Command::new("security")
        .args(["find-generic-password", "-a", account, "-s", service, "-w"])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let key = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (out.status.success() && !key.is_empty()).then_some(key)
}

/// Saves (or with an empty key, removes) a provider key. The key is passed
/// on stdin to `security -i`, so it never shows up in a process list.
fn key_set(p: Provider, key: &str) -> Result<(), String> {
    if !keychain_supported(std::env::consts::OS) {
        return Err("saving voice keys isn't available on this system yet".into());
    }
    let key = key.trim();
    let service = key_service(p);
    let line = if key.is_empty() {
        format!("delete-generic-password -a ttyl -s \"{service}\"\n")
    } else {
        if !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        {
            return Err("that doesn't look like an API key".into());
        }
        format!("add-generic-password -U -a ttyl -s \"{service}\" -w \"{key}\"\n")
    };
    let mut child = Command::new("security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut pipe) = child.stdin.take() {
        pipe.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
    }
    child.wait().map_err(|e| e.to_string())?;
    if !key.is_empty() && keychain_read("ttyl", &service).is_none() {
        return Err("the Keychain didn't keep the key".into());
    }
    Ok(())
}

// ---- commands ----------------------------------------------------------------

#[tauri::command]
pub fn speech_prefs(speech: tauri::State<'_, Speech>) -> SpeechPrefs {
    speech.prefs()
}

#[tauri::command]
pub fn speech_set_prefs(app: AppHandle, prefs: SpeechPrefs) -> Result<(), String> {
    let prefs = prefs.clamped();
    let _ = std::fs::create_dir_all(crate::daemon::data_dir());
    std::fs::write(
        prefs_path(),
        serde_json::to_vec_pretty(&prefs).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    *app.state::<Speech>().prefs.lock().unwrap() = prefs.clone();
    if prefs.mode == rules::SpeakMode::Off {
        stop(&app);
    }
    emit(&app, SpeechEvent::Prefs { prefs });
    crate::refresh_voice_menu(&app);
    Ok(())
}

/// Sets only the mode, for the menu bar.
pub fn set_mode(app: &AppHandle, mode: rules::SpeakMode) {
    let mut prefs = app.state::<Speech>().prefs();
    prefs.mode = mode;
    if let Err(e) = speech_set_prefs(app.clone(), prefs) {
        emit(app, SpeechEvent::Error { message: e });
    }
}

/// Voices for the current provider, best first.
#[tauri::command]
pub async fn speech_voices(app: AppHandle) -> Result<Vec<VoiceOption>, String> {
    let provider = app.state::<Speech>().prefs().provider;
    match provider {
        Provider::System => tauri::async_runtime::spawn_blocking(move || {
            system_voices(&app)
                .into_iter()
                .map(|v| VoiceOption {
                    id: v.clone(),
                    name: v,
                })
                .collect()
        })
        .await
        .map_err(|e| e.to_string()),
        Provider::Openai => Ok(rules::OPENAI_VOICES
            .iter()
            .map(|v| VoiceOption {
                id: v.to_string(),
                name: v.to_string(),
            })
            .collect()),
        Provider::Elevenlabs => elevenlabs_fetch(app).await,
    }
}

/// The voice each open mate speaks with right now.
#[tauri::command]
pub fn speech_assigned(app: AppHandle) -> Vec<(String, Option<String>)> {
    let prefs = app.state::<Speech>().prefs();
    app.state::<std::sync::Arc<crate::Daemon>>()
        .views()
        .into_iter()
        .map(|c| {
            let v = voice_for(&app, &prefs, c.name.as_deref(), c.slot);
            (c.id, v)
        })
        .collect()
}

/// Reads a message aloud now ("Read aloud" in a box), whatever the mode.
#[tauri::command]
pub fn speech_read(app: AppHandle, mate_id: String, text: String, speak: Option<String>) {
    let mate = app.state::<std::sync::Arc<crate::Daemon>>().view(&mate_id);
    let reply = Reply {
        text: &text,
        speak: speak.as_deref(),
        ..Default::default()
    };
    stop(&app);
    if let Some(t) = rules::read_aloud(reply, None, rules::ALWAYS_CHARS) {
        enqueue(&app, Some(mate_id), mate.as_ref(), t);
    }
}

/// Plays a sample of one voice, for the settings panel.
#[tauri::command]
pub fn speech_preview(app: AppHandle, voice: Option<String>, text: String) {
    let prefs = app.state::<Speech>().prefs();
    stop(&app);
    app.state::<Speech>().queue.lock().unwrap().push_back(Item {
        mate_id: None,
        text,
        provider: prefs.provider,
        voice,
        rate: prefs.rate,
    });
    start_worker(&app);
}

#[tauri::command]
pub fn speech_stop(app: AppHandle) {
    stop(&app);
    emit(&app, SpeechEvent::Idle);
}

/// Owner messages that were spoken, so replies to them can talk back.
#[tauri::command]
pub fn speech_expect(speech: tauri::State<'_, Speech>, msg_ids: Vec<String>) {
    let mut v = speech.voiced.lock().unwrap();
    v.extend(msg_ids);
    while v.len() > VOICED_KEEP {
        v.pop_front();
    }
}

/// Which providers have a key saved. Never the keys themselves.
#[tauri::command]
pub async fn speech_keys() -> serde_json::Value {
    tauri::async_runtime::spawn_blocking(|| {
        serde_json::json!({
            "openai": key_get(Provider::Openai).is_some(),
            "elevenlabs": key_get(Provider::Elevenlabs).is_some(),
        })
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn speech_set_key(app: AppHandle, provider: String, key: String) -> Result<(), String> {
    let p = Provider::from_id(&provider)
        .filter(|p| p.is_cloud())
        .ok_or("unknown provider")?;
    tauri::async_runtime::spawn_blocking(move || key_set(p, &key))
        .await
        .map_err(|e| e.to_string())??;
    *app.state::<Speech>().elevenlabs_voices.lock().unwrap() = None;
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod keychain_tests {
    use super::keychain_supported;

    #[test]
    fn only_macos_has_the_keychain_command() {
        assert!(keychain_supported("macos"));
        assert!(!keychain_supported("windows"));
        assert!(!keychain_supported("linux"));
    }
}
