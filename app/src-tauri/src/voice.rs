//! Voice input, transcribed on this Mac with whisper.cpp. Audio never leaves
//! the machine and is never stored (docs/SPEC.md, "Voice input").
//!
//! Push-to-talk records while a key or the mic button is held and sends the
//! transcript to the input bar on release. Open mic listens continuously,
//! splits speech into utterances with a simple energy detector, and turns
//! itself off after ten quiet minutes or when the screen locks. Routing the
//! text to mates happens in the UI, with the same rules as typing.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

pub const SAMPLE_RATE: u32 = 16_000;
/// A pause this long ends an utterance in open mic.
pub const END_OF_UTTERANCE: Duration = Duration::from_millis(700);
/// Open mic turns off after this long without speech.
pub const OPEN_MIC_IDLE: Duration = Duration::from_secs(10 * 60);
const FRAME: usize = (SAMPLE_RATE as usize) * 30 / 1000;
const MIN_UTTERANCE: usize = (SAMPLE_RATE as usize) * 3 / 10;
const MAX_UTTERANCE: usize = (SAMPLE_RATE as usize) * 30;

pub const DEFAULT_MODEL: &str = "ggml-base.en.bin";
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Off,
    PushToTalk,
    OpenMic,
}

/// Sent to every window on `ttyl://voice`.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum VoiceEvent {
    State { mode: Mode, live: bool },
    Level { level: f32 },
    Partial { text: String },
    Final { text: String, mode: Mode },
    Model { progress: f32 },
    Error { message: String },
}

// ---- pure parts ---------------------------------------------------------

/// Turns interleaved device audio into 16 kHz mono, carrying the fractional
/// read position across callbacks.
pub struct Resampler {
    from: u32,
    channels: usize,
    pos: f64,
    last: f32,
}

impl Resampler {
    pub fn new(from: u32, channels: usize) -> Self {
        Self {
            from,
            channels: channels.max(1),
            pos: 0.0,
            last: 0.0,
        }
    }

    pub fn push(&mut self, interleaved: &[f32], out: &mut Vec<f32>) {
        let mono: Vec<f32> = interleaved
            .chunks(self.channels)
            .map(|c| c.iter().sum::<f32>() / c.len() as f32)
            .collect();
        if mono.is_empty() {
            return;
        }
        let step = self.from as f64 / SAMPLE_RATE as f64;
        // `pos` is relative to the sample before this chunk (`last`).
        while self.pos < mono.len() as f64 {
            let i = self.pos.floor() as isize - 1;
            let frac = (self.pos - self.pos.floor()) as f32;
            let a = if i < 0 { self.last } else { mono[i as usize] };
            let b = mono[(i + 1) as usize];
            out.push(a + (b - a) * frac);
            self.pos += step;
        }
        self.pos -= mono.len() as f64;
        self.last = *mono.last().unwrap();
    }
}

pub fn rms(frame: &[f32]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt()
}

/// Energy-based speech detector over 30 ms frames with an adaptive noise
/// floor. Returns a finished utterance after a 700 ms pause.
pub struct Vad {
    floor: f32,
    speaking: bool,
    voiced_run: usize,
    /// Voiced frames in the current utterance; a click or a cough is too
    /// short to count as speech even with the preroll and trailing pause.
    voiced_total: usize,
    silence: usize,
    utterance: Vec<f32>,
    pending: Vec<f32>,
    /// Frames kept before speech starts, so the first syllable isn't cut.
    preroll: std::collections::VecDeque<Vec<f32>>,
}

impl Default for Vad {
    fn default() -> Self {
        Self {
            floor: 0.005,
            speaking: false,
            voiced_run: 0,
            voiced_total: 0,
            silence: 0,
            utterance: Vec::new(),
            pending: Vec::new(),
            preroll: Default::default(),
        }
    }
}

impl Vad {
    fn threshold(&self) -> f32 {
        (self.floor * 3.0).max(0.012)
    }

    pub fn speaking(&self) -> bool {
        self.speaking
    }

    /// Feeds 16 kHz mono audio; returns any utterances that ended.
    pub fn push(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        let mut done = Vec::new();
        self.pending.extend_from_slice(samples);
        let end_frames = END_OF_UTTERANCE.as_millis() as usize / 30;
        while self.pending.len() >= FRAME {
            let frame: Vec<f32> = self.pending.drain(..FRAME).collect();
            let level = rms(&frame);
            let voiced = level > self.threshold();
            if !voiced {
                // Track the room's noise slowly, only while quiet.
                self.floor = self.floor * 0.95 + level * 0.05;
            }
            if self.speaking {
                self.utterance.extend_from_slice(&frame);
                if voiced {
                    self.silence = 0;
                    self.voiced_total += 1;
                } else {
                    self.silence += 1;
                }
                if self.silence >= end_frames || self.utterance.len() >= MAX_UTTERANCE {
                    self.speaking = false;
                    self.silence = 0;
                    let u = std::mem::take(&mut self.utterance);
                    let voiced = std::mem::take(&mut self.voiced_total);
                    if voiced * FRAME >= MIN_UTTERANCE {
                        done.push(u);
                    }
                }
            } else {
                self.preroll.push_back(frame);
                if self.preroll.len() > 10 {
                    self.preroll.pop_front();
                }
                self.voiced_run = if voiced { self.voiced_run + 1 } else { 0 };
                if self.voiced_run >= 3 {
                    self.speaking = true;
                    self.voiced_total = self.voiced_run;
                    self.voiced_run = 0;
                    self.utterance = self.preroll.drain(..).flatten().collect();
                }
            }
        }
        done
    }
}

/// Whisper writes things like `[BLANK_AUDIO]` or `(wind blowing)` for
/// non-speech; drop those and tidy spacing.
pub fn clean_transcript(raw: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for ch in raw.chars() {
        match ch {
            '[' | '(' => depth += 1,
            ']' | ')' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

// ---- vocabulary ---------------------------------------------------------

/// Longest prompt handed to Whisper; it only reads the last 224 tokens.
const MAX_PROMPT: usize = 400;
/// Most custom words kept.
pub const MAX_WORDS: usize = 60;

/// The words Whisper should expect: ttyl itself, your mates' names and
/// your own words. A prompt in Whisper's own style ("pam, eng, …") makes
/// it spell those names the way they are written, which voice routing
/// depends on (docs/DESIGN.md, "Voice knows your words").
pub fn vocab_prompt(mates: &[String], custom: &[String]) -> String {
    let mut seen = std::collections::HashSet::new();
    let mut words: Vec<&str> = Vec::new();
    for w in std::iter::once("ttyl")
        .chain(mates.iter().map(String::as_str))
        .chain(custom.iter().map(String::as_str))
    {
        let w = w.trim();
        if w.is_empty() || !seen.insert(w.to_lowercase()) {
            continue;
        }
        words.push(w);
    }
    let mut out = String::new();
    for w in words {
        if out.len() + w.len() + 2 > MAX_PROMPT {
            break;
        }
        if !out.is_empty() {
            out.push_str(", ");
        }
        out.push_str(w);
    }
    if out.is_empty() {
        out
    } else {
        format!("{out}.")
    }
}

/// Custom words from settings: trimmed, one per entry, no repeats.
pub fn clean_words(words: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    words
        .iter()
        .map(|w| w.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|w| !w.is_empty() && w.len() <= 40 && seen.insert(w.to_lowercase()))
        .take(MAX_WORDS)
        .collect()
}

fn words_path() -> PathBuf {
    crate::daemon::data_dir().join("voice-words.json")
}

fn load_words() -> Vec<String> {
    std::fs::read(words_path())
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
        .map(|w| clean_words(&w))
        .unwrap_or_default()
}

#[cfg(not(test))]
fn mode_path() -> PathBuf {
    crate::daemon::data_dir().join("voice-mode.json")
}

/// Under test the saved mode lives in a temp file the test names, never in
/// the owner's own data dir: these tests drive the real transitions, and the
/// real transitions write.
#[cfg(test)]
fn mode_path() -> PathBuf {
    tests::saved_mode_path()
}

/// The dictation mode the owner last chose. Nothing saved means push-to-talk:
/// that is what the hotkey has always done, and it is what makes a panel's mic
/// work on a fresh Mac. A saved open mic comes back as push-to-talk — quitting
/// with the microphone live is not a request to reopen it at the next launch.
fn load_mode() -> Mode {
    saved_mode(std::fs::read(mode_path()).ok().as_deref())
}

/// What a saved file means, split out so it is tested without a data dir.
/// Only a saved `off` is honoured: anything else, including an open mic and a
/// missing or unreadable file, comes back as push-to-talk.
fn saved_mode(bytes: Option<&[u8]>) -> Mode {
    match bytes.and_then(|b| serde_json::from_slice::<Mode>(b).ok()) {
        Some(Mode::Off) => Mode::Off,
        _ => Mode::PushToTalk,
    }
}

/// Written only when the owner chooses a mode, inside the same locked step
/// that puts it in memory (`Voice::choose`). A fallback that nothing asked
/// for — the model would not load, the Mac has no microphone — stays in
/// memory, so a bad afternoon does not cost the owner their setting.
fn save_mode(mode: Mode) {
    let path = mode_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec(&mode) {
        let _ = std::fs::write(&path, bytes);
    }
}

#[derive(Default)]
struct Vocab {
    mates: Vec<String>,
    custom: Option<Vec<String>>,
}

// ---- model --------------------------------------------------------------

pub fn model_path(name: &str) -> PathBuf {
    crate::daemon::data_dir().join("models").join(name)
}

/// Downloads the model on first use, reporting progress.
pub async fn ensure_model(app: &AppHandle, name: &str) -> anyhow::Result<PathBuf> {
    use futures_util::StreamExt;
    let path = model_path(name);
    if path.exists() {
        return Ok(path);
    }
    std::fs::create_dir_all(path.parent().unwrap())?;
    let res = reqwest::get(format!("{MODEL_URL}{name}"))
        .await?
        .error_for_status()?;
    let total = res.content_length().unwrap_or(0) as f32;
    let tmp = path.with_extension("part");
    let mut file = tokio::fs::File::create(&tmp).await?;
    let mut got = 0f32;
    let mut last = 0f32;
    let mut body = res.bytes_stream();
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = body.next().await {
        let chunk = chunk?;
        got += chunk.len() as f32;
        file.write_all(&chunk).await?;
        if total > 0.0 && got / total - last > 0.02 {
            last = got / total;
            let _ = app.emit("ttyl://voice", VoiceEvent::Model { progress: last });
        }
    }
    file.flush().await?;
    if got < 10_000_000.0 {
        anyhow::bail!("the speech model download looks incomplete");
    }
    tokio::fs::rename(&tmp, &path).await?;
    let _ = app.emit("ttyl://voice", VoiceEvent::Model { progress: 1.0 });
    Ok(path)
}

pub struct Transcriber {
    ctx: whisper_rs::WhisperContext,
}

impl Transcriber {
    pub fn load(path: &std::path::Path) -> anyhow::Result<Self> {
        let ctx = whisper_rs::WhisperContext::new_with_params(
            path,
            whisper_rs::WhisperContextParameters::default(),
        )
        .map_err(|e| anyhow::anyhow!("could not load the speech model: {e}"))?;
        Ok(Self { ctx })
    }

    pub fn transcribe(&self, audio: &[f32], prompt: &str) -> anyhow::Result<String> {
        use whisper_rs::{FullParams, SamplingStrategy};
        let mut state = self
            .ctx
            .create_state()
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        params.set_language(Some("en"));
        params.set_n_threads(4);
        params.set_no_context(true);
        params.set_single_segment(true);
        params.set_suppress_blank(true);
        if !prompt.is_empty() {
            params.set_initial_prompt(prompt);
        }
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_special(false);
        params.set_print_timestamps(false);
        // Whisper wants at least a second of audio.
        let mut padded;
        let audio = if audio.len() < SAMPLE_RATE as usize {
            padded = audio.to_vec();
            padded.resize(SAMPLE_RATE as usize + 1600, 0.0);
            &padded[..]
        } else {
            audio
        };
        state
            .full(params, audio)
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        let mut text = String::new();
        for seg in state.as_iter() {
            if let Ok(s) = seg.to_str_lossy() {
                text.push_str(&s);
            }
        }
        Ok(clean_transcript(&text))
    }
}

// ---- capture ------------------------------------------------------------

enum Cmd {
    Stop,
}

struct Capture {
    stop: mpsc::Sender<Cmd>,
}

/// How long to wait for the microphone to start before giving up on it.
const DEVICE_WAIT: Duration = Duration::from_secs(5);

/// Whether the microphone may still be opened. The caller withdraws this when
/// it gives up waiting, so a device that took longer to prepare than we wait
/// cannot open itself behind a cancellation that has already returned (#1047
/// review). Playing and withdrawing take the same lock, so one of them is
/// always first and the other knows it.
#[derive(Default)]
struct Gate(Mutex<Permit>);

#[derive(Default, Clone, Copy, PartialEq)]
enum Permit {
    /// Nobody has given up and nothing is playing yet.
    #[default]
    Waiting,
    Playing,
    Revoked,
}

impl Gate {
    /// The worker, with the stream built and ready: plays it unless the
    /// caller has already given up. `false` means it must be dropped unplayed.
    fn play_now(&self, play: impl FnOnce() -> anyhow::Result<()>) -> anyhow::Result<bool> {
        let mut permit = self.0.lock().unwrap();
        if *permit == Permit::Revoked {
            return Ok(false);
        }
        play()?;
        *permit = Permit::Playing;
        Ok(true)
    }

    /// The caller gave up waiting. `true` when it was in time and the stream
    /// will never play; `false` when it is already playing, and dropping the
    /// stop channel is what stops it.
    fn revoke(&self) -> bool {
        let mut permit = self.0.lock().unwrap();
        if *permit == Permit::Playing {
            return false;
        }
        *permit = Permit::Revoked;
        true
    }
}

/// Runs the microphone on its own thread (cpal streams aren't `Send`):
/// `prepare` builds it, `play` starts it, and the stream lives in that thread
/// until the `Capture` is dropped. Waits `wait` for it to be playing. The
/// device is a parameter so the tests can stall it without a sound card.
fn run_capture<S: 'static>(
    wait: Duration,
    prepare: impl FnOnce() -> anyhow::Result<S> + Send + 'static,
    play: impl FnOnce(&S) -> anyhow::Result<()> + Send + 'static,
) -> anyhow::Result<Capture> {
    let (stop_tx, stop_rx) = mpsc::channel::<Cmd>();
    let (ready_tx, ready_rx) = mpsc::channel::<anyhow::Result<()>>();
    let gate = Arc::new(Gate::default());
    let worker = Arc::clone(&gate);
    std::thread::spawn(move || {
        let stream = match prepare() {
            Ok(stream) => stream,
            Err(e) => {
                let _ = ready_tx.send(Err(e));
                return;
            }
        };
        match worker.play_now(|| play(&stream)) {
            // Playing: hold it until the capture is dropped or stopped. If
            // the caller gave up a moment ago, both channels are gone and
            // this falls straight through, which stops the stream.
            Ok(true) => {
                let _ = ready_tx.send(Ok(()));
                let _ = stop_rx.recv();
            }
            // Given up on while the device was preparing: never played.
            Ok(false) => {}
            Err(e) => {
                let _ = ready_tx.send(Err(e));
            }
        }
        drop(stream);
    });
    match ready_rx.recv_timeout(wait) {
        Ok(Ok(())) => Ok(Capture { stop: stop_tx }),
        Ok(Err(e)) => Err(e),
        Err(_) => {
            gate.revoke();
            Err(anyhow::anyhow!("the microphone did not start"))
        }
    }
}

/// Starts the microphone and hands 16 kHz mono chunks to `sink`.
fn start_capture(sink: mpsc::Sender<Vec<f32>>) -> anyhow::Result<Capture> {
    run_capture(
        DEVICE_WAIT,
        move || {
            use cpal::traits::{DeviceTrait, HostTrait};
            let host = cpal::default_host();
            let device = host
                .default_input_device()
                .ok_or_else(|| anyhow::anyhow!("no microphone found"))?;
            let supported = device.default_input_config()?;
            let format = supported.sample_format();
            let config: cpal::StreamConfig = supported.into();
            let mut rs = Resampler::new(config.sample_rate, config.channels as usize);
            let err = |e| eprintln!("ttyl: microphone error: {e}");
            Ok(match format {
                cpal::SampleFormat::F32 => device.build_input_stream(
                    config,
                    move |data: &[f32], _| {
                        let mut out = Vec::with_capacity(data.len() / 2);
                        rs.push(data, &mut out);
                        let _ = sink.send(out);
                    },
                    err,
                    None,
                )?,
                cpal::SampleFormat::I16 => device.build_input_stream(
                    config,
                    move |data: &[i16], _| {
                        let f: Vec<f32> = data.iter().map(|s| *s as f32 / 32768.0).collect();
                        let mut out = Vec::with_capacity(f.len() / 2);
                        rs.push(&f, &mut out);
                        let _ = sink.send(out);
                    },
                    err,
                    None,
                )?,
                other => anyhow::bail!("unsupported microphone format {other:?}"),
            })
        },
        |stream: &cpal::Stream| {
            use cpal::traits::StreamTrait;
            Ok(stream.play()?)
        },
    )
}

// ---- controller ---------------------------------------------------------

#[derive(Default)]
struct State {
    mode: Option<Mode>,
    capture: Option<Capture>,
    /// Push-to-talk audio for the current hold.
    held: Option<Arc<Mutex<Vec<f32>>>>,
    generation: u64,
    /// The owner's latest intent. Every mode change and every press or
    /// release bumps it, so a start that was waiting on the model knows the
    /// owner has moved on and must not take the microphone (#1047 review).
    epoch: u64,
}

#[derive(Default)]
pub struct Voice {
    state: Mutex<State>,
    /// Held while the microphone is being opened, and by every transition
    /// that cancels one. Opening a device is slow and cannot be undone
    /// halfway, so a cancellation waits for it rather than finishing while
    /// the stream is still being played (#1047 review).
    opening: Mutex<()>,
    transcriber: Mutex<Option<Arc<Transcriber>>>,
    busy: Arc<AtomicBool>,
    vocab: Mutex<Vocab>,
}

impl Voice {
    /// The mode, read from disk the first time, as the custom words are.
    /// `Voice::default()` starts with none, so without this every launch
    /// reported `off` and every panel's mic was inert for the session (#1047).
    pub fn mode(&self) -> Mode {
        let mut st = self.state.lock().unwrap();
        *st.mode.get_or_insert_with(load_mode)
    }

    /// A push-to-talk hold is recording.
    pub fn holding(&self) -> bool {
        self.state.lock().unwrap().held.is_some()
    }

    /// Your custom words, read from disk the first time.
    pub fn custom_words(&self) -> Vec<String> {
        let mut v = self.vocab.lock().unwrap();
        v.custom.get_or_insert_with(load_words).clone()
    }

    /// What Whisper is told to expect right now.
    pub fn prompt(&self) -> String {
        let custom = self.custom_words();
        let v = self.vocab.lock().unwrap();
        vocab_prompt(&v.mates, &custom)
    }

    fn emit(app: &AppHandle, ev: VoiceEvent) {
        let _ = app.emit("ttyl://voice", ev);
    }

    fn live(&self) -> bool {
        self.state.lock().unwrap().capture.is_some()
    }

    fn publish(app: &AppHandle) {
        let voice = app.state::<Voice>();
        Self::emit(
            app,
            VoiceEvent::State {
                mode: voice.mode(),
                live: voice.live(),
            },
        );
        crate::daemon::set_mic_indicator(app, voice.live());
    }

    async fn transcriber(&self, app: &AppHandle) -> anyhow::Result<Arc<Transcriber>> {
        if let Some(t) = self.transcriber.lock().unwrap().clone() {
            return Ok(t);
        }
        let path = ensure_model(app, DEFAULT_MODEL).await?;
        let t = tauri::async_runtime::spawn_blocking(move || Transcriber::load(&path)).await??;
        let t = Arc::new(t);
        *self.transcriber.lock().unwrap() = Some(Arc::clone(&t));
        Ok(t)
    }

    /// The owner's new choice, in one locked step: the intent epoch, the
    /// microphone, the hold, the mode in memory and the mode on disk all move
    /// together. Nothing can land between them, so a start that was waiting on
    /// the model cannot install a microphone the owner has since turned off,
    /// and the choice is on disk before anything slow happens to it.
    /// `only` names the capture the choice belongs to: the open mic's own
    /// idle timer passes the generation it was reading, so a push-to-talk it
    /// queued cannot overwrite an Off the owner chose first. `None` is the
    /// owner choosing, which always wins. `None` back means the choice is
    /// stale and nothing was touched.
    fn choose(&self, mode: Mode, only: Option<u64>) -> Option<u64> {
        let _opening = self.opening.lock().unwrap();
        let mut st = self.state.lock().unwrap();
        if only.is_some_and(|gen| st.generation != gen) {
            return None;
        }
        halt(&mut st);
        st.epoch += 1;
        st.mode = Some(mode);
        save_mode(mode);
        Some(st.epoch)
    }

    /// Takes the microphone for a press, or for a release, in the same locked
    /// step as the mode it is checked against: `None` when the mode refuses
    /// it, or when a hold is already running. A press the mode refuses claims
    /// nothing, so it cannot cancel a choice the owner just made.
    ///
    /// Off means off on both paths. The panel mics already refuse while the
    /// mode is off (InlineComposer's PanelMic) and say so; the hotkey recorded
    /// anyway, so the two disagreed about what the owner had turned off
    /// (#1047). A release still runs: it has nothing left to emit (choosing a
    /// mode drops the hold) and it leaves the microphone stopped either way.
    fn claim_ptt(&self, down: bool) -> Option<u64> {
        let mut st = self.state.lock().unwrap();
        let mode = *st.mode.get_or_insert_with(load_mode);
        if mode == Mode::OpenMic || (down && (mode == Mode::Off || st.held.is_some())) {
            return None;
        }
        st.epoch += 1;
        Some(st.epoch)
    }

    /// Voice could not start — no model, no microphone. The shell reports off
    /// so the windows and the menu agree with what the Mac can actually do,
    /// but the owner's saved choice is left alone: nobody asked for this, and
    /// a transient failure must not cost them the setting (#1047 review).
    /// False when they have chosen again since, so a failure that arrives
    /// late cannot undo what they picked meanwhile.
    fn fall_back_off(&self, epoch: u64) -> bool {
        let mut st = self.state.lock().unwrap();
        if st.epoch != epoch {
            return false;
        }
        halt(&mut st);
        st.mode = Some(Mode::Off);
        true
    }

    /// Ends a hold: takes what it recorded and stops the microphone in one
    /// locked step, and only while this release is still the latest intent.
    /// An older release cannot stop a newer open mic or swallow a newer hold
    /// (#1047 review). The outer `None` is that stale release; the inner one
    /// is a release that had nothing recorded.
    #[allow(clippy::option_option)]
    fn end_hold(&self, epoch: u64) -> Option<Option<Arc<Mutex<Vec<f32>>>>> {
        let _opening = self.opening.lock().unwrap();
        let mut st = self.state.lock().unwrap();
        if st.epoch != epoch {
            return None;
        }
        let held = st.held.take();
        halt(&mut st);
        Some(held)
    }

    /// True while `epoch` is still the owner's latest intent.
    fn current(&self, epoch: u64) -> bool {
        self.state.lock().unwrap().epoch == epoch
    }

    /// Installs a freshly started microphone, unless the owner has moved on
    /// since `epoch` was claimed. Returns the generation the reader thread
    /// runs under, or `None` when the start is stale — then `capture` is
    /// dropped here, which stops the stream.
    fn install(
        &self,
        epoch: u64,
        capture: Capture,
        held: Option<Arc<Mutex<Vec<f32>>>>,
    ) -> Option<u64> {
        let mut st = self.state.lock().unwrap();
        if st.epoch != epoch {
            return None;
        }
        st.capture = Some(capture);
        if held.is_some() {
            st.held = held;
        }
        Some(st.generation)
    }
}

/// Stops the microphone and drops whatever a hold had recorded, and moves the
/// generation on so the reader thread ends. Turning voice off mid-hold used to
/// leave `held` behind: the release refused to clear it, so the next hold was
/// ignored for the rest of the session and its release could emit the old
/// audio (#1047 review).
fn halt(st: &mut State) {
    if let Some(c) = st.capture.take() {
        let _ = c.stop.send(Cmd::Stop);
    }
    st.held = None;
    st.generation += 1;
}

/// Opens the microphone for `epoch` and installs it — or does neither, when
/// the owner has already moved on. The device is never started for an intent
/// that has lost its race, so a press that resumes after the owner let go, or
/// turned voice off, does not light the microphone for an instant (#1047
/// review). `start` is the device: the tests count its calls.
fn open_capture(
    voice: &Voice,
    epoch: u64,
    sink: mpsc::Sender<Vec<f32>>,
    held: Option<Arc<Mutex<Vec<f32>>>>,
    start: impl FnOnce(mpsc::Sender<Vec<f32>>) -> anyhow::Result<Capture>,
) -> anyhow::Result<Option<u64>> {
    // Held across the whole open, and taken by every transition that would
    // cancel it: a cancellation cannot finish between the check below and the
    // device playing, and whatever is opened here is either installed or
    // dropped before that cancellation returns.
    let _opening = voice.opening.lock().unwrap();
    if !voice.current(epoch) {
        return Ok(None);
    }
    let capture = start(sink)?;
    // The epoch can still move while the device is preparing, from a thread
    // that claimed before we took the lock. Then this capture is dropped
    // here, which stops it.
    Ok(voice.install(epoch, capture, held))
}

/// Sets the voice mode. Open mic starts listening at once; push-to-talk
/// waits for a hold.
pub async fn set_mode(app: AppHandle, mode: Mode) -> Result<(), String> {
    set_mode_for(app, mode, None).await
}

/// `only` is the open mic's own generation when its idle timer is the one
/// asking; see `Voice::choose`.
async fn set_mode_for(app: AppHandle, mode: Mode, only: Option<u64>) -> Result<(), String> {
    let voice = app.state::<Voice>();
    // The choice is the owner's, and it is saved here: a press that lands
    // while the model loads takes the microphone, not the choice (#1047
    // review). Everything after this point is about the microphone alone.
    let Some(epoch) = voice.choose(mode, only) else {
        return Ok(());
    };
    if mode != Mode::Off {
        // Load (or download) the model up front so the first words count.
        if let Err(e) = voice.transcriber(&app).await {
            if voice.fall_back_off(epoch) {
                Voice::publish(&app);
                crate::refresh_voice_menu(&app);
            }
            return Err(e.to_string());
        }
    }
    if mode == Mode::OpenMic {
        if let Err(e) = start_open_mic(&app, epoch) {
            // No microphone on this Mac. Saying "open mic" while nothing is
            // listening would leave every press refused with no way back, so
            // the shell reports off and the windows and menu are told.
            if voice.fall_back_off(epoch) {
                Voice::publish(&app);
                crate::refresh_voice_menu(&app);
            }
            return Err(e.to_string());
        }
    }
    // The model can take a while. If the owner has pressed the mic or chosen
    // again meanwhile, that newer intent owns the microphone and the windows.
    if !voice.current(epoch) {
        return Ok(());
    }
    Voice::publish(&app);
    crate::refresh_voice_menu(&app);
    Ok(())
}

fn start_open_mic(app: &AppHandle, epoch: u64) -> anyhow::Result<()> {
    let voice = app.state::<Voice>();
    let (tx, rx) = mpsc::channel::<Vec<f32>>();
    let Some(gen) = open_capture(&voice, epoch, tx, None, start_capture)? else {
        return Ok(());
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let mut vad = Vad::default();
        let mut last_speech = Instant::now();
        let mut last_level = Instant::now();
        let mut last_lock_check = Instant::now();
        while let Ok(chunk) = rx
            .recv_timeout(Duration::from_secs(1))
            .or_else(|e| match e {
                mpsc::RecvTimeoutError::Timeout => Ok(Vec::new()),
                mpsc::RecvTimeoutError::Disconnected => Err(()),
            })
        {
            let voice = app.state::<Voice>();
            if voice.state.lock().unwrap().generation != gen {
                return;
            }
            // A mate talking through the speakers isn't the owner talking.
            if crate::speech::mic_should_ignore() {
                vad = Vad::default();
                last_speech = Instant::now();
                continue;
            }
            if last_level.elapsed() > Duration::from_millis(50) && !chunk.is_empty() {
                last_level = Instant::now();
                Voice::emit(&app, VoiceEvent::Level { level: rms(&chunk) });
            }
            for utterance in vad.push(&chunk) {
                last_speech = Instant::now();
                transcribe_and_emit(&app, utterance, Mode::OpenMic);
            }
            if vad.speaking() {
                last_speech = Instant::now();
            }
            let locked = last_lock_check.elapsed() > Duration::from_secs(2) && {
                last_lock_check = Instant::now();
                screen_locked()
            };
            if last_speech.elapsed() > OPEN_MIC_IDLE || locked {
                let app = app.clone();
                // Only while this open mic is still the one running: an Off
                // the owner chose first must not be overwritten by the
                // push-to-talk this queued (#1047 review).
                tauri::async_runtime::spawn(async move {
                    let _ = set_mode_for(app, Mode::PushToTalk, Some(gen)).await;
                });
                return;
            }
        }
    });
    Ok(())
}

fn transcribe_and_emit(app: &AppHandle, audio: Vec<f32>, mode: Mode) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let voice = app.state::<Voice>();
        let t = match voice.transcriber(&app).await {
            Ok(t) => t,
            Err(e) => {
                Voice::emit(
                    &app,
                    VoiceEvent::Error {
                        message: e.to_string(),
                    },
                );
                return;
            }
        };
        let prompt = voice.prompt();
        match tauri::async_runtime::spawn_blocking(move || t.transcribe(&audio, &prompt)).await {
            Ok(Ok(text)) if !text.is_empty() => Voice::emit(&app, VoiceEvent::Final { text, mode }),
            Ok(Ok(_)) => {}
            Ok(Err(e)) => Voice::emit(
                &app,
                VoiceEvent::Error {
                    message: e.to_string(),
                },
            ),
            Err(e) => Voice::emit(
                &app,
                VoiceEvent::Error {
                    message: e.to_string(),
                },
            ),
        }
    });
}

/// Starts or ends a push-to-talk hold (the hotkey or the mic button).
pub async fn push_to_talk(app: AppHandle, down: bool) -> Result<(), String> {
    let voice = app.state::<Voice>();
    // The mode is read and the intent claimed in one step, so a mode change
    // cannot slip between the two (#1047 review).
    let Some(epoch) = voice.claim_ptt(down) else {
        return Ok(());
    };
    if down {
        // Talking over a mate stops it, like interrupting a person.
        crate::speech::stop(&app);
        let t = voice.transcriber(&app).await.map_err(|e| e.to_string())?;
        let (tx, rx) = mpsc::channel::<Vec<f32>>();
        let held = Arc::new(Mutex::new(Vec::<f32>::new()));
        // Let go, or voice turned off, while the model loaded: the hold is
        // over before it began, so the microphone is never opened.
        let Some(gen) = open_capture(&voice, epoch, tx, Some(Arc::clone(&held)), start_capture)
            .map_err(|e| e.to_string())?
        else {
            return Ok(());
        };
        Voice::publish(&app);
        let busy = Arc::clone(&voice.busy);
        let app2 = app.clone();
        let prompt = voice.prompt();
        std::thread::spawn(move || {
            let mut last_level = Instant::now();
            let mut last_partial = Instant::now();
            while let Ok(chunk) = rx.recv() {
                if app2.state::<Voice>().state.lock().unwrap().generation != gen {
                    return;
                }
                if last_level.elapsed() > Duration::from_millis(50) {
                    last_level = Instant::now();
                    Voice::emit(&app2, VoiceEvent::Level { level: rms(&chunk) });
                }
                let snapshot = {
                    let mut h = held.lock().unwrap();
                    h.extend_from_slice(&chunk);
                    (last_partial.elapsed() > Duration::from_millis(900)).then(|| h.clone())
                };
                // One partial transcript at a time, about once a second.
                if let Some(audio) = snapshot {
                    if !busy.swap(true, Ordering::SeqCst) {
                        last_partial = Instant::now();
                        let (t, busy, app3, prompt) = (
                            Arc::clone(&t),
                            Arc::clone(&busy),
                            app2.clone(),
                            prompt.clone(),
                        );
                        std::thread::spawn(move || {
                            if let Ok(text) = t.transcribe(&audio, &prompt) {
                                if !text.is_empty() {
                                    Voice::emit(&app3, VoiceEvent::Partial { text });
                                }
                            }
                            busy.store(false, Ordering::SeqCst);
                        });
                    }
                }
            }
        });
    } else {
        // Taking the audio and stopping the microphone are one step, and only
        // for a release that is still the latest intent (#1047 review).
        let Some(held) = voice.end_hold(epoch) else {
            return Ok(());
        };
        Voice::publish(&app);
        if let Some(held) = held {
            let audio = std::mem::take(&mut *held.lock().unwrap());
            if audio.len() >= MIN_UTTERANCE {
                transcribe_and_emit(&app, audio, Mode::PushToTalk);
            }
        }
    }
    Ok(())
}

/// Shows a voice error in the windows that listen for it.
pub fn report(app: &AppHandle, message: String) {
    Voice::emit(app, VoiceEvent::Error { message });
}

#[tauri::command]
pub async fn voice_set_mode(app: AppHandle, mode: Mode) -> Result<(), String> {
    set_mode(app, mode).await
}

#[tauri::command]
pub async fn voice_ptt(app: AppHandle, down: bool) -> Result<(), String> {
    push_to_talk(app, down).await
}

/// The open mates' names, sent by the input bar whenever they change.
#[tauri::command]
pub fn voice_set_mates(voice: tauri::State<'_, Voice>, names: Vec<String>) {
    voice.vocab.lock().unwrap().mates = names;
}

#[tauri::command]
pub fn voice_words(voice: tauri::State<'_, Voice>) -> Vec<String> {
    voice.custom_words()
}

/// Saves your own words (Settings > Voice & alerts).
#[tauri::command]
pub fn voice_set_words(
    voice: tauri::State<'_, Voice>,
    words: Vec<String>,
) -> Result<Vec<String>, String> {
    let words = clean_words(&words);
    let path = words_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(
        &path,
        serde_json::to_vec(&words).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    voice.vocab.lock().unwrap().custom = Some(words.clone());
    Ok(words)
}

#[tauri::command]
pub fn voice_state(voice: tauri::State<'_, Voice>) -> serde_json::Value {
    serde_json::json!({ "mode": voice.mode(), "live": voice.live() })
}

#[cfg(target_os = "macos")]
pub(crate) fn screen_locked() -> bool {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::CFString;
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }
    // SAFETY: the function returns a +1 dictionary or null; we take ownership
    // under the create rule and only read from it.
    unsafe {
        let d = CGSessionCopyCurrentDictionary();
        if d.is_null() {
            return false;
        }
        let dict: CFDictionary<CFString, CFType> = CFDictionary::wrap_under_create_rule(d);
        dict.find(CFString::from_static_string("CGSSessionScreenIsLocked"))
            .and_then(|v| v.downcast::<CFBoolean>())
            .map(bool::from)
            .unwrap_or(false)
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn screen_locked() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn prompt_lists_names_once() {
        let mates = vec!["pam".to_string(), "eng".to_string(), "Pam".to_string()];
        let custom = vec!["Tauri".to_string(), " ".to_string()];
        assert_eq!(vocab_prompt(&mates, &custom), "ttyl, pam, eng, Tauri.");
        assert_eq!(vocab_prompt(&[], &[]), "ttyl.");
    }

    #[test]
    fn prompt_stays_short() {
        let mates: Vec<String> = (0..200).map(|i| format!("mate-number-{i}")).collect();
        assert!(vocab_prompt(&mates, &[]).len() <= MAX_PROMPT + 1);
    }

    #[test]
    fn words_are_cleaned() {
        let w = clean_words(&[
            "  Supabase ".into(),
            "supabase".into(),
            "".into(),
            "two  words".into(),
        ]);
        assert_eq!(w, vec!["Supabase".to_string(), "two words".to_string()]);
    }

    fn tone(secs: f32, amp: f32) -> Vec<f32> {
        let n = (SAMPLE_RATE as f32 * secs) as usize;
        (0..n)
            .map(|i| {
                amp * (i as f32 * 2.0 * std::f32::consts::PI * 220.0 / SAMPLE_RATE as f32).sin()
            })
            .collect()
    }

    #[test]
    fn resampler_keeps_duration() {
        let mut r = Resampler::new(48_000, 2);
        let mut out = Vec::new();
        // One second of stereo 48 kHz in uneven chunks.
        let input = vec![0.5f32; 96_000];
        for chunk in input.chunks(1234) {
            r.push(chunk, &mut out);
        }
        assert!((out.len() as i64 - 16_000).abs() <= 2, "{}", out.len());
        assert!(out.iter().all(|s| (s - 0.5).abs() < 1e-4 || *s == 0.0));
    }

    #[test]
    fn vad_splits_utterances_on_pauses() {
        let mut vad = Vad::default();
        let mut audio = tone(0.5, 0.0);
        audio.extend(tone(1.0, 0.3));
        audio.extend(tone(1.0, 0.0));
        audio.extend(tone(0.8, 0.3));
        audio.extend(tone(1.0, 0.0));
        let mut found = Vec::new();
        for chunk in audio.chunks(800) {
            found.extend(vad.push(chunk));
        }
        assert_eq!(found.len(), 2);
        assert!(found[0].len() as f32 / SAMPLE_RATE as f32 > 1.0);
    }

    #[test]
    fn vad_ignores_clicks() {
        let mut vad = Vad::default();
        let mut audio = tone(0.5, 0.0);
        audio.extend(tone(0.06, 0.5));
        audio.extend(tone(1.5, 0.0));
        let found: usize = audio.chunks(800).map(|c| vad.push(c).len()).sum();
        assert_eq!(found, 0);
    }

    thread_local! {
        /// Where this test's saved mode lives. One file per test, so tests
        /// that write the mode stay out of each other's way and out of the
        /// owner's data dir.
        static MODE_FILE: std::cell::RefCell<PathBuf> =
            std::cell::RefCell::new(std::env::temp_dir().join("ttyl-voice-mode-unset.json"));
    }

    pub(super) fn saved_mode_path() -> PathBuf {
        MODE_FILE.with(|f| f.borrow().clone())
    }

    /// Points the saved mode at this test's own file, empty to begin with, as
    /// a Mac that has never been told a dictation mode.
    fn fresh_mac(name: &str) {
        let path = std::env::temp_dir().join(format!("ttyl-voice-mode-{name}.json"));
        let _ = std::fs::remove_file(&path);
        MODE_FILE.with(|f| *f.borrow_mut() = path);
    }

    /// A microphone that is already stopped: the reader side is gone, so the
    /// stop it is sent goes nowhere, which is what a dropped capture does.
    fn capture() -> Capture {
        Capture {
            stop: mpsc::channel().0,
        }
    }

    /// Stands in for the device, counting how often it was really opened.
    fn device(
        starts: &AtomicUsize,
    ) -> impl FnOnce(mpsc::Sender<Vec<f32>>) -> anyhow::Result<Capture> + '_ {
        |_| {
            starts.fetch_add(1, Ordering::SeqCst);
            Ok(capture())
        }
    }

    /// What a press would record.
    fn hold() -> Option<Arc<Mutex<Vec<f32>>>> {
        Some(Arc::new(Mutex::new(Vec::new())))
    }

    /// #1047 review: the owner turns voice off between the press reading the
    /// mode and the press opening the microphone. The press must not take the
    /// microphone, and must not even light it: `start_capture` plays the
    /// stream before anything can refuse the capture.
    #[test]
    fn a_press_loses_to_the_off_the_owner_chose_after_it() {
        fresh_mac("press-vs-off");
        let v = Voice::default();
        v.choose(Mode::PushToTalk, None).unwrap();

        // The press reads push-to-talk and claims its intent in one step.
        let press = v.claim_ptt(true).expect("push-to-talk takes a press");
        // The model is still loading when the owner turns voice off.
        v.choose(Mode::Off, None).unwrap();

        let starts = AtomicUsize::new(0);
        let opened = open_capture(&v, press, mpsc::channel().0, hold(), device(&starts)).unwrap();
        assert_eq!(opened, None, "the press does not take the microphone");
        assert_eq!(
            starts.load(Ordering::SeqCst),
            0,
            "the device is never opened"
        );
        let st = v.state.lock().unwrap();
        assert!(st.capture.is_none());
        assert!(st.held.is_none());
        drop(st);
        // And the next press is refused outright, as the panel mics are.
        assert_eq!(v.claim_ptt(true), None);
    }

    /// #1047 review: let go while the model loads and the press that resumes
    /// must leave the microphone shut.
    #[test]
    fn letting_go_while_the_model_loads_leaves_the_microphone_shut() {
        fresh_mac("release-vs-press");
        let v = Voice::default();
        v.choose(Mode::PushToTalk, None).unwrap();
        let press = v.claim_ptt(true).unwrap();
        let release = v.claim_ptt(false).expect("a release always runs");
        assert_ne!(press, release);

        let starts = AtomicUsize::new(0);
        assert_eq!(
            open_capture(&v, press, mpsc::channel().0, hold(), device(&starts)).unwrap(),
            None,
        );
        assert_eq!(starts.load(Ordering::SeqCst), 0);
        assert!(v.state.lock().unwrap().capture.is_none());
    }

    /// #1047 review: the saved mode is the owner's choice, not a casualty of
    /// the press that followed it. Off on disk, the owner picks push-to-talk,
    /// and presses the hotkey before the model has loaded: the next launch
    /// still comes back push-to-talk.
    #[test]
    fn a_press_while_the_model_loads_does_not_lose_the_chosen_mode() {
        fresh_mac("press-vs-save");
        let v = Voice::default();
        v.choose(Mode::Off, None).unwrap();
        assert_eq!(load_mode(), Mode::Off);

        let picked = v.choose(Mode::PushToTalk, None).unwrap(); // Settings, model still loading.
        let press = v.claim_ptt(true).expect("the mode is push-to-talk now");
        assert_ne!(press, picked);

        // set_mode resumes, finds the press ahead of it, and leaves the
        // microphone alone — but the choice was saved when it was made.
        assert!(!v.current(picked), "the press owns the microphone");
        assert_eq!(load_mode(), Mode::PushToTalk, "and the next launch agrees");
        // The press itself still opens the device.
        let starts = AtomicUsize::new(0);
        assert!(
            open_capture(&v, press, mpsc::channel().0, hold(), device(&starts))
                .unwrap()
                .is_some()
        );
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    /// #1047 review: a start that was waiting on the model never takes the
    /// microphone behind the owner's newer choice.
    #[test]
    fn a_start_the_owner_moved_on_from_never_takes_the_microphone() {
        fresh_mac("stale-start");
        let v = Voice::default();
        let opening = v.choose(Mode::OpenMic, None).unwrap(); // waiting on the model
        let off = v.choose(Mode::Off, None).unwrap(); // the owner picks Off meanwhile
        assert!(!v.current(opening), "the older start knows it is stale");

        let starts = AtomicUsize::new(0);
        assert_eq!(
            open_capture(&v, opening, mpsc::channel().0, hold(), device(&starts)).unwrap(),
            None,
        );
        assert_eq!(starts.load(Ordering::SeqCst), 0);
        let st = v.state.lock().unwrap();
        assert!(
            st.capture.is_none(),
            "no microphone opened behind the owner"
        );
        assert!(st.held.is_none(), "and no hold resurrected");
        drop(st);
        assert_eq!(
            load_mode(),
            Mode::Off,
            "the owner's choice is the saved one"
        );

        // The owner's own choice still installs.
        assert!(
            open_capture(&v, off, mpsc::channel().0, None, device(&starts))
                .unwrap()
                .is_some()
        );
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert!(v.state.lock().unwrap().capture.is_some());
    }

    /// #1047 review: voice turned off during a hold. The hold goes with it, or
    /// the next press is ignored for the rest of the session (`held` is still
    /// set) and its release emits the old audio.
    #[test]
    fn turning_voice_off_during_a_hold_drops_the_hold() {
        fresh_mac("off-mid-hold");
        let v = Voice::default();
        v.choose(Mode::PushToTalk, None).unwrap();
        let press = v.claim_ptt(true).unwrap();
        let held = Arc::new(Mutex::new(vec![0.2_f32; 64]));
        assert!(v
            .install(press, capture(), Some(Arc::clone(&held)))
            .is_some());
        assert!(v.holding());
        let before = v.state.lock().unwrap().generation;

        v.choose(Mode::Off, None).unwrap(); // the menu bar, mid-hold
        let st = v.state.lock().unwrap();
        assert!(st.held.is_none(), "the next hold is heard, not ignored");
        assert!(st.capture.is_none());
        assert!(st.generation > before, "the reader thread stops with it");
        drop(st);

        // Back on, and the press that follows is a fresh hold.
        v.choose(Mode::PushToTalk, None).unwrap();
        let next = v.claim_ptt(true).expect("a press is taken again");
        assert!(v.install(next, capture(), hold()).is_some());
        assert!(v.holding());
    }

    /// #1047 review: the model would not load, or the Mac has no microphone.
    /// The shell reports off so the windows match what it can do, but the
    /// owner keeps the setting they chose: the next launch tries again.
    #[test]
    fn a_failure_reports_off_without_costing_the_owner_their_choice() {
        fresh_mac("model-fails");
        let v = Voice::default();
        let opening = v.choose(Mode::OpenMic, None).unwrap();
        assert!(v.fall_back_off(opening));
        assert_eq!(v.mode(), Mode::Off, "the windows and the menu say off");
        assert_eq!(
            load_mode(),
            Mode::PushToTalk,
            "but the next launch comes back on (a saved open mic is push-to-talk)"
        );
        assert!(
            v.state.lock().unwrap().capture.is_none(),
            "and nothing is left listening"
        );

        // A failure that arrives late cannot undo a newer choice.
        let newer = v.choose(Mode::PushToTalk, None).unwrap();
        assert!(!v.fall_back_off(opening));
        assert_eq!(v.mode(), Mode::PushToTalk);
        assert!(v.current(newer));
    }

    /// #1047 review: the owner turns voice off while the device is being
    /// prepared. The capture that lands a moment later is never installed,
    /// and it is dropped where it was built, which stops it.
    #[test]
    fn a_cancellation_while_the_device_prepares_leaves_nothing_listening() {
        fresh_mac("cancel-mid-open");
        let v = Voice::default();
        v.choose(Mode::PushToTalk, None).unwrap();
        let press = v.claim_ptt(true).unwrap();

        let starts = AtomicUsize::new(0);
        let opened = open_capture(&v, press, mpsc::channel().0, hold(), |_| {
            starts.fetch_add(1, Ordering::SeqCst);
            // Off lands from another thread while the device is preparing.
            v.state.lock().unwrap().epoch += 1;
            Ok(capture())
        })
        .unwrap();
        assert_eq!(starts.load(Ordering::SeqCst), 1, "the device did open");
        assert_eq!(opened, None, "and it is refused, not installed");
        let st = v.state.lock().unwrap();
        assert!(st.capture.is_none(), "nothing is left listening");
        assert!(st.held.is_none());
    }

    /// #1047 review: that cancellation does not get to finish while the
    /// stream is still being played. It waits for the open, then stops it, so
    /// the microphone is never live once Off has returned.
    #[test]
    fn off_waits_for_a_microphone_that_is_still_opening() {
        fresh_mac("off-waits");
        let v = Arc::new(Voice::default());
        v.choose(Mode::PushToTalk, None).unwrap();
        let press = v.claim_ptt(true).unwrap();
        let preparing = Arc::new(AtomicUsize::new(0)); // 1 while the device opens
        let (began, device_began) = mpsc::channel();
        let (finish, may_finish) = mpsc::channel();

        let (v2, busy2) = (Arc::clone(&v), Arc::clone(&preparing));
        let opener = std::thread::spawn(move || {
            open_capture(&v2, press, mpsc::channel().0, hold(), |_| {
                busy2.store(1, Ordering::SeqCst);
                began.send(()).unwrap();
                may_finish.recv().unwrap();
                busy2.store(0, Ordering::SeqCst);
                Ok(capture())
            })
            .unwrap()
        });
        device_began.recv().unwrap(); // the device is preparing now

        let (v3, busy3) = (Arc::clone(&v), Arc::clone(&preparing));
        let off = std::thread::spawn(move || {
            v3.choose(Mode::Off, None).unwrap();
            // Off has returned: the device cannot still be opening.
            busy3.load(Ordering::SeqCst)
        });
        // Long enough for Off to be inside `choose`, blocked on the open.
        std::thread::sleep(Duration::from_millis(50));
        finish.send(()).unwrap();
        assert_eq!(off.join().unwrap(), 0, "Off waited for the device");
        opener.join().unwrap();

        let st = v.state.lock().unwrap();
        assert!(st.capture.is_none(), "and stopped whatever had opened");
        assert!(st.held.is_none());
    }

    /// Stands in for the cpal stream: it says when it is dropped, so a test
    /// can wait for the device worker to be done instead of sleeping.
    struct FakeStream(mpsc::Sender<()>);
    impl Drop for FakeStream {
        fn drop(&mut self) {
            let _ = self.0.send(());
        }
    }

    /// #1047 review: the device takes longer to prepare than we wait for it.
    /// The caller gives up, and the owner's Off has returned by then, so the
    /// worker must drop the stream rather than play it when it finally gets
    /// there.
    #[test]
    fn a_device_that_prepares_past_the_wait_never_plays() {
        let plays = Arc::new(AtomicUsize::new(0));
        let (go, wait_for_go) = mpsc::channel::<()>();
        let (dropped, stream_dropped) = mpsc::channel::<()>();
        let counted = Arc::clone(&plays);

        let started = run_capture(
            Duration::from_millis(20),
            move || {
                // Still preparing the device when the caller gives up.
                wait_for_go.recv().unwrap();
                Ok(FakeStream(dropped))
            },
            move |_: &FakeStream| {
                counted.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        );
        let err = match started {
            Err(e) => e,
            Ok(_) => panic!("the caller should have given up on the device"),
        };
        assert!(err.to_string().contains("did not start"));

        // Off has returned. Now let the device finish preparing.
        go.send(()).unwrap();
        stream_dropped
            .recv_timeout(Duration::from_secs(5))
            .expect("the stream is dropped, not held");
        assert_eq!(
            plays.load(Ordering::SeqCst),
            0,
            "the microphone is never opened"
        );
    }

    /// The same handshake the other way round: a device that is ready in time
    /// plays once, and dropping the capture stops it.
    #[test]
    fn a_device_that_is_ready_in_time_plays_once_and_stops() {
        let plays = Arc::new(AtomicUsize::new(0));
        let (dropped, stream_dropped) = mpsc::channel::<()>();
        let counted = Arc::clone(&plays);
        let capture = run_capture(
            Duration::from_secs(5),
            move || Ok(FakeStream(dropped)),
            move |_: &FakeStream| {
                counted.fetch_add(1, Ordering::SeqCst);
                Ok(())
            },
        )
        .expect("the microphone started");
        assert_eq!(plays.load(Ordering::SeqCst), 1);
        assert!(
            stream_dropped.try_recv().is_err(),
            "and it keeps listening until it is stopped"
        );

        drop(capture); // what `halt` does
        stream_dropped
            .recv_timeout(Duration::from_secs(5))
            .expect("the stream goes with the capture");
    }

    /// #1047 review: a release that is no longer the latest intent must not
    /// stop a newer open mic or swallow a newer hold.
    #[test]
    fn a_stale_release_leaves_the_newer_microphone_alone() {
        fresh_mac("stale-release");
        let v = Voice::default();
        v.choose(Mode::PushToTalk, None).unwrap();
        let press = v.claim_ptt(true).unwrap();
        let held = Arc::new(Mutex::new(vec![0.3_f32; 32]));
        v.install(press, capture(), Some(Arc::clone(&held)))
            .unwrap();
        let release = v.claim_ptt(false).unwrap();

        // The owner starts an open mic before the release is served.
        let open = v.choose(Mode::OpenMic, None).unwrap();
        let starts = AtomicUsize::new(0);
        assert!(
            open_capture(&v, open, mpsc::channel().0, None, device(&starts))
                .unwrap()
                .is_some()
        );

        assert!(
            v.end_hold(release).is_none(),
            "the stale release takes nothing"
        );
        assert!(
            v.state.lock().unwrap().capture.is_some(),
            "and the open mic keeps listening"
        );
    }

    /// #1047 review: the open mic's idle timer queues a push-to-talk. If the
    /// owner chose Off first, that queued choice must not overwrite it.
    #[test]
    fn the_idle_timers_push_to_talk_cannot_overwrite_a_later_off() {
        fresh_mac("idle-timer");
        let v = Voice::default();
        let open = v.choose(Mode::OpenMic, None).unwrap();
        let starts = AtomicUsize::new(0);
        let gen = open_capture(&v, open, mpsc::channel().0, None, device(&starts))
            .unwrap()
            .expect("the open mic is listening");

        // The owner turns voice off; the timer fires a moment later.
        v.choose(Mode::Off, None).unwrap();
        assert_eq!(v.choose(Mode::PushToTalk, Some(gen)), None);
        assert_eq!(v.mode(), Mode::Off);
        assert_eq!(load_mode(), Mode::Off, "and the next launch agrees");
    }

    /// #1047: the mode outlives the session, an open mic does not reopen itself
    /// at launch, and a fresh Mac gets a working panel mic rather than a dead one.
    #[test]
    fn saved_mode_survives_a_restart() {
        let of = |m: Mode| serde_json::to_vec(&m).unwrap();
        assert_eq!(saved_mode(Some(&of(Mode::Off))), Mode::Off);
        assert_eq!(saved_mode(Some(&of(Mode::PushToTalk))), Mode::PushToTalk);
        // Quitting with the microphone live is not a request to reopen it.
        assert_eq!(saved_mode(Some(&of(Mode::OpenMic))), Mode::PushToTalk);
        // Nothing saved yet, or a file we cannot read.
        assert_eq!(saved_mode(None), Mode::PushToTalk);
        assert_eq!(saved_mode(Some(b"not json")), Mode::PushToTalk);
    }

    #[test]
    fn transcripts_drop_non_speech_tags() {
        assert_eq!(clean_transcript(" [BLANK_AUDIO]"), "");
        assert_eq!(
            clean_transcript(" research, check my PRs (keyboard clicking) "),
            "research, check my PRs"
        );
    }
}
