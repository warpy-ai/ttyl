//! Voice output: which replies are read aloud, what is said, and in which
//! voice (docs/DESIGN.md, "Voice output").

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// When replies are read aloud.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeakMode {
    /// Never on its own. "Read aloud" in a box still works. The default:
    /// nothing is spoken until you turn it on.
    #[default]
    Never,
    /// Only while a call is on, and only the call's mates.
    InCall,
    /// Every reply, routines included, up to about a minute of speech.
    Always,
}

impl<'de> Deserialize<'de> for SpeakMode {
    /// Reads older settings too: a plain on/off, and the four modes before
    /// these three (`off`, `conversation`, `short`, `always`). `conversation`
    /// was the old default, so it reads as Never like anything unknown, and
    /// one unknown word keeps the rest of the settings.
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(match serde_json::Value::deserialize(d)? {
            serde_json::Value::Bool(true) => SpeakMode::Always,
            serde_json::Value::Bool(false) => SpeakMode::Never,
            serde_json::Value::String(s) => match s.as_str() {
                "in_call" => SpeakMode::InCall,
                "always" | "on" | "short" => SpeakMode::Always,
                _ => SpeakMode::Never,
            },
            _ => SpeakMode::Never,
        })
    }
}

/// Who makes the sound.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    /// The voices installed on the Mac, through `say`. Nothing leaves the
    /// machine.
    #[default]
    System,
    /// OpenAI's speech API, with the owner's key.
    Openai,
    /// ElevenLabs, with the owner's key.
    Elevenlabs,
}

impl Provider {
    pub fn id(self) -> &'static str {
        match self {
            Provider::System => "system",
            Provider::Openai => "openai",
            Provider::Elevenlabs => "elevenlabs",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "system" => Some(Provider::System),
            "openai" => Some(Provider::Openai),
            "elevenlabs" => Some(Provider::Elevenlabs),
            _ => None,
        }
    }

    /// Whether replies leave the Mac with this provider.
    pub fn is_cloud(self) -> bool {
        self != Provider::System
    }
}

pub const MIN_RATE: u32 = 120;
pub const MAX_RATE: u32 = 320;
pub const DEFAULT_RATE: u32 = 195;

fn default_rate() -> u32 {
    DEFAULT_RATE
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechPrefs {
    #[serde(default)]
    pub mode: SpeakMode,
    #[serde(default)]
    pub provider: Provider,
    /// Words per minute for Mac voices.
    #[serde(default = "default_rate")]
    pub rate: u32,
    /// Chosen voices, keyed by [`voice_key`], as `provider:voice`.
    #[serde(default)]
    pub voices: BTreeMap<String, String>,
}

impl Default for SpeechPrefs {
    fn default() -> Self {
        Self {
            mode: SpeakMode::default(),
            provider: Provider::default(),
            rate: DEFAULT_RATE,
            voices: BTreeMap::new(),
        }
    }
}

impl SpeechPrefs {
    /// Keeps values in range after loading or an edit from the UI.
    pub fn clamped(mut self) -> Self {
        self.rate = self.rate.clamp(MIN_RATE, MAX_RATE);
        self.voices
            .retain(|k, v| !k.is_empty() && parse_choice(v).is_some());
        self
    }

    /// The voice to use for a mate: its chosen one if that still exists
    /// for the current provider, else a stable default for its slot.
    /// `available` is ranked best first (see [`rank_system_voices`]).
    pub fn voice_for(&self, name: Option<&str>, slot: u32, available: &[String]) -> Option<String> {
        let chosen = name
            .and_then(|n| self.voices.get(&voice_key(Some(n), slot)))
            .or_else(|| self.voices.get(&voice_key(None, slot)))
            .and_then(|v| parse_choice(v));
        if let Some((p, v)) = chosen {
            if p == self.provider && available.iter().any(|a| a == v) {
                return Some(v.to_owned());
            }
        }
        default_voice(slot, available)
    }
}

/// Settings key for a mate's voice: its name when it has one (names are
/// stable, and routines reuse them), else its identity slot.
pub fn voice_key(name: Option<&str>, slot: u32) -> String {
    match name {
        Some(n) if !n.is_empty() => n.to_ascii_lowercase(),
        _ => format!("slot:{slot}"),
    }
}

/// Splits a stored `provider:voice`.
pub fn parse_choice(v: &str) -> Option<(Provider, &str)> {
    let (p, voice) = v.split_once(':')?;
    let p = Provider::from_id(p)?;
    (!voice.is_empty()).then_some((p, voice))
}

pub fn default_voice(slot: u32, available: &[String]) -> Option<String> {
    if available.is_empty() {
        return None;
    }
    Some(available[slot as usize % available.len()].clone())
}

/// OpenAI's built-in voices, in the order slots get them.
pub const OPENAI_VOICES: &[&str] = &[
    "nova", "onyx", "coral", "echo", "sage", "ash", "shimmer", "fable", "ballad", "alloy", "verse",
];

// ---- what gets said -----------------------------------------------------

/// A reply, as the speech rules see it.
#[derive(Debug, Clone, Copy, Default)]
pub struct Reply<'a> {
    pub text: &'a str,
    /// The mate's own spoken version, when it gave one.
    pub speak: Option<&'a str>,
    /// Its mate is in the call that is on.
    pub in_call: bool,
    /// It answers a routine's prompt.
    pub routine: bool,
}

pub const CALL_CHARS: usize = 420;
pub const ALWAYS_CHARS: usize = 1200;
pub const THE_REST: &str = "The rest is in the box.";

/// What to say for a reply under `mode`, or `None` to stay quiet.
/// `speaker` is prefixed when several mates could be talking.
pub fn utterance(mode: SpeakMode, reply: Reply<'_>, speaker: Option<&str>) -> Option<String> {
    let limit = match mode {
        SpeakMode::Never => return None,
        SpeakMode::InCall if !reply.in_call || reply.routine => return None,
        SpeakMode::InCall => CALL_CHARS,
        SpeakMode::Always => ALWAYS_CHARS,
    };
    read_aloud(reply, speaker, limit)
}

/// What "Read aloud" says for a message, whatever the mode.
pub fn read_aloud(reply: Reply<'_>, speaker: Option<&str>, limit: usize) -> Option<String> {
    let base = match reply.speak.map(spoken_text).filter(|s| !s.is_empty()) {
        Some(s) => s,
        None => spoken_text(reply.text),
    };
    if base.is_empty() {
        return None;
    }
    let (mut body, cut) = clip(&base, limit);
    if cut {
        body.push(' ');
        body.push_str(THE_REST);
    }
    Some(match speaker {
        Some(name) => format!("{name} says: {body}"),
        None => body,
    })
}

/// How a mate is introduced when several could be talking.
pub fn speaker_name(name: Option<&str>, number: u32) -> String {
    match name {
        Some(n) if !n.is_empty() => n.replace('-', " "),
        _ => format!("Number {number}"),
    }
}

/// Turns a light-markdown reply into something a voice can read: no code
/// blocks, tables, link targets or formatting marks.
pub fn spoken_text(md: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut fence: Option<&str> = None;
    let mut had_code = false;
    let mut had_table = false;
    for raw in md.lines() {
        let line = raw.trim();
        if let Some(f) = fence {
            if line.starts_with(f) {
                fence = None;
            }
            continue;
        }
        if line.starts_with("```") || line.starts_with("~~~") {
            fence = Some(&line[..3]);
            had_code = true;
            continue;
        }
        if line.starts_with('|') {
            had_table = true;
            continue;
        }
        if line.is_empty()
            || line
                .chars()
                .all(|c| matches!(c, '-' | '*' | '_' | '=' | ' '))
        {
            continue;
        }
        let line = strip_block_marks(line);
        let mut text = inline(line);
        let text_trim = text.trim_end();
        if text_trim.is_empty() {
            continue;
        }
        text.truncate(text_trim.len());
        if !text.ends_with(['.', '!', '?', ':', ';', ',']) {
            text.push('.');
        }
        parts.push(text);
    }
    if had_code {
        parts.push("The code is in the box.".into());
    }
    if had_table {
        parts.push("The table is in the box.".into());
    }
    collapse_ws(&parts.join(" "))
}

fn strip_block_marks(mut line: &str) -> &str {
    loop {
        let before = line;
        line = line.trim_start_matches('>').trim_start();
        if let Some(rest) = line.strip_prefix(|c| c == '#') {
            line = rest.trim_start_matches('#').trim_start();
        }
        for bullet in ["- [ ] ", "- [x] ", "- ", "* ", "+ ", "• "] {
            if let Some(rest) = line.strip_prefix(bullet) {
                line = rest;
            }
        }
        let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits > 0 && digits < 4 {
            if let Some(rest) = line[digits..]
                .strip_prefix(". ")
                .or_else(|| line[digits..].strip_prefix(") "))
            {
                line = rest;
            }
        }
        if line == before {
            return line;
        }
    }
}

fn inline(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // ![alt](url) and [text](url): keep the words.
        if c == '[' || (c == '!' && chars.get(i + 1) == Some(&'[')) {
            let start = if c == '!' { i + 2 } else { i + 1 };
            if let Some(close) = find(&chars, start, ']') {
                if chars.get(close + 1) == Some(&'(') {
                    if let Some(end) = find(&chars, close + 2, ')') {
                        out.extend(&chars[start..close]);
                        i = end + 1;
                        continue;
                    }
                }
            }
        }
        if c == '`' {
            if let Some(end) = find(&chars, i + 1, '`') {
                let code: String = chars[i + 1..end].iter().collect();
                if code.chars().count() <= 32 {
                    out.push_str(&code);
                } else {
                    out.push_str("some code");
                }
                i = end + 1;
                continue;
            }
        }
        if (c == '*' || c == '~') || (c == '_' && chars.get(i + 1) == Some(&'_')) {
            i += 1;
            continue;
        }
        if starts_with(&chars, i, "https://") || starts_with(&chars, i, "http://") {
            while i < chars.len() && !chars[i].is_whitespace() && chars[i] != ')' {
                i += 1;
            }
            out.push_str("a link");
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

fn find(chars: &[char], from: usize, needle: char) -> Option<usize> {
    (from..chars.len()).find(|&j| chars[j] == needle)
}

fn starts_with(chars: &[char], at: usize, pat: &str) -> bool {
    pat.chars()
        .enumerate()
        .all(|(k, p)| chars.get(at + k) == Some(&p))
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Cuts at a sentence boundary under `limit` characters, or at a word
/// boundary when the first sentence is already too long. The flag says
/// whether anything was dropped.
pub fn clip(s: &str, limit: usize) -> (String, bool) {
    if s.chars().count() <= limit {
        return (s.to_owned(), false);
    }
    let mut out = String::new();
    for sentence in sentences(s) {
        if out.chars().count() + sentence.chars().count() + 1 > limit {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(sentence);
    }
    if out.is_empty() {
        let mut taken = 0;
        for word in s.split_whitespace() {
            if taken + word.chars().count() + 1 > limit {
                break;
            }
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(word);
            taken = out.chars().count();
        }
        let trimmed = out.trim_end_matches([',', ';', ':']).len();
        out.truncate(trimmed);
        out.push('…');
    }
    (out, true)
}

fn sentences(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let bytes = s.as_bytes();
    for (i, c) in s.char_indices() {
        if matches!(c, '.' | '!' | '?') {
            let next = bytes.get(i + 1);
            if next.is_none() || next == Some(&b' ') {
                out.push(s[start..=i].trim());
                start = i + 1;
            }
        }
    }
    let rest = s[start..].trim();
    if !rest.is_empty() {
        out.push(rest);
    }
    out
}

// ---- Mac voices -----------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SystemVoice {
    pub name: String,
    /// Like `en_US`.
    pub locale: String,
}

/// Parses `say -v '?'`: `Name   en_US    # Sample sentence.`
pub fn parse_say_voices(out: &str) -> Vec<SystemVoice> {
    out.lines()
        .filter_map(|line| {
            let left = line.split_once('#').map_or(line, |(l, _)| l).trim_end();
            let (name, locale) = left.rsplit_once(char::is_whitespace)?;
            let name = name.trim();
            let ok = locale.len() >= 2
                && locale
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            (ok && !name.is_empty()).then(|| SystemVoice {
                name: name.to_owned(),
                locale: locale.to_owned(),
            })
        })
        .collect()
}

/// Joke and sound-effect voices that ship with macOS. Never a default.
const NOVELTY: &[&str] = &[
    "Albert",
    "Bad News",
    "Bahh",
    "Bells",
    "Boing",
    "Bubbles",
    "Cellos",
    "Good News",
    "Jester",
    "Organ",
    "Superstar",
    "Trinoids",
    "Whisper",
    "Wobble",
    "Zarvox",
];

/// Natural-sounding voices that come with most Macs, in the order slots
/// get them.
const PREFERRED: &[&str] = &[
    "Samantha", "Daniel", "Karen", "Moira", "Rishi", "Tessa", "Alex", "Fred", "Ralph", "Kathy",
];

/// Orders installed voices best first for `language` (like `en`): downloaded
/// Premium and Enhanced voices, then the familiar defaults, then the rest.
/// Novelty voices are left out, and other languages are used only when
/// none match.
pub fn rank_system_voices(voices: &[SystemVoice], language: &str) -> Vec<String> {
    let usable: Vec<&SystemVoice> = voices
        .iter()
        .filter(|v| !NOVELTY.contains(&base_name(&v.name)))
        .collect();
    let lang: Vec<&SystemVoice> = usable
        .iter()
        .copied()
        .filter(|v| v.locale.split(['_', '-']).next() == Some(language))
        .collect();
    let pool = if lang.is_empty() { usable } else { lang };
    let mut ranked: Vec<(u32, usize, &str)> = pool
        .iter()
        .map(|v| {
            let tier = if v.name.contains("(Premium)") {
                0
            } else if v.name.contains("(Enhanced)") {
                1
            } else if PREFERRED.contains(&base_name(&v.name)) {
                2
            } else if v.name.contains('(') {
                // Eloquence voices like "Eddy (English (US))": usable, robotic.
                4
            } else {
                3
            };
            let order = PREFERRED
                .iter()
                .position(|p| *p == base_name(&v.name))
                .unwrap_or(usize::MAX);
            (tier, order, v.name.as_str())
        })
        .collect();
    ranked.sort();
    let mut out: Vec<String> = Vec::new();
    for (_, _, name) in ranked {
        if !out.iter().any(|o| o == name) {
            out.push(name.to_owned());
        }
    }
    out
}

fn base_name(name: &str) -> &str {
    name.split(" (").next().unwrap_or(name).trim()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_reads_as_sentences() {
        let md = "## Short version\n\n- **3 PRs** need you\n- one is [blocked on CI](https://ci.example/1)\n\n```rust\nfn main() {}\n```\nSee https://example.com/x for more.";
        assert_eq!(
            spoken_text(md),
            "Short version. 3 PRs need you. one is blocked on CI. See a link for more. The code is in the box."
        );
    }

    #[test]
    fn inline_code_and_tables() {
        let md = "Run `cargo test` then `a_really_long_command --with --many --flags --and --more`.\n\n| a | b |\n|---|---|\n| 1 | 2 |";
        assert_eq!(
            spoken_text(md),
            "Run cargo test then some code. The table is in the box."
        );
        // Single underscores inside words survive.
        assert_eq!(
            spoken_text("rename snake_case_name"),
            "rename snake_case_name."
        );
    }

    #[test]
    fn modes_decide_what_is_said() {
        let typed = Reply {
            text: "All 212 tests pass.",
            ..Default::default()
        };
        let in_call = Reply {
            in_call: true,
            ..typed
        };
        let routine = Reply {
            routine: true,
            ..typed
        };
        assert_eq!(utterance(SpeakMode::Never, in_call, None), None);
        assert_eq!(utterance(SpeakMode::InCall, typed, None), None);
        assert_eq!(
            utterance(SpeakMode::InCall, in_call, None).as_deref(),
            Some("All 212 tests pass.")
        );
        assert_eq!(
            utterance(
                SpeakMode::InCall,
                Reply {
                    routine: true,
                    ..in_call
                },
                None
            ),
            None
        );
        assert!(utterance(SpeakMode::Always, typed, None).is_some());
        assert_eq!(
            utterance(SpeakMode::Always, routine, Some("research")).as_deref(),
            Some("research says: All 212 tests pass.")
        );
    }

    #[test]
    fn older_speak_settings_still_load() {
        let mode = |json: &str| {
            serde_json::from_str::<SpeechPrefs>(&format!(r#"{{"mode":{json},"rate":200}}"#))
                .unwrap()
                .mode
        };
        assert_eq!(mode("true"), SpeakMode::Always);
        assert_eq!(mode("false"), SpeakMode::Never);
        assert_eq!(mode(r#""off""#), SpeakMode::Never);
        assert_eq!(mode(r#""conversation""#), SpeakMode::Never);
        assert_eq!(mode(r#""short""#), SpeakMode::Always);
        assert_eq!(mode(r#""always""#), SpeakMode::Always);
        assert_eq!(mode(r#""whisper""#), SpeakMode::Never);
        assert_eq!(SpeechPrefs::default().mode, SpeakMode::Never);
        for m in [SpeakMode::Never, SpeakMode::InCall, SpeakMode::Always] {
            assert_eq!(mode(&serde_json::to_string(&m).unwrap()), m);
        }
        assert_eq!(
            serde_json::to_string(&SpeakMode::InCall).unwrap(),
            r#""in_call""#
        );
    }

    #[test]
    fn long_replies_are_cut_at_a_sentence() {
        let text = "First point here. Second point is a bit longer than that. Third.";
        let (out, cut) = clip(text, 40);
        assert_eq!(out, "First point here.");
        assert!(cut);
        let r = Reply {
            text,
            ..Default::default()
        };
        assert_eq!(
            read_aloud(r, None, 40).as_deref(),
            Some("First point here. The rest is in the box.")
        );
        // One endless sentence is cut between words.
        let (out, cut) = clip("one two three four five six", 12);
        assert_eq!(out, "one two…");
        assert!(cut);
        assert_eq!(clip("short", 10), ("short".into(), false));
    }

    #[test]
    fn empty_replies_say_nothing() {
        let r = Reply {
            text: "```\ncode only\n```",
            ..Default::default()
        };
        // Code alone still says where it went.
        assert_eq!(
            read_aloud(r, None, 100).as_deref(),
            Some("The code is in the box.")
        );
        let r = Reply {
            text: "---",
            ..Default::default()
        };
        assert_eq!(read_aloud(r, None, 100), None);
    }

    #[test]
    fn parses_say_voice_list() {
        let out = "Albert              en_US    # Hello! My name is Albert.\n\
                   Ava (Premium)       en_US    # Hello! My name is Ava.\n\
                   Daniel              en_GB    # Hello! My name is Daniel.\n\
                   Eddy (English (US)) en_US    # Hello! My name is Eddy.\n\
                   Amélie              fr_CA    # Bonjour, je m’appelle Amélie.\n\
                   Samantha            en_US    # Hello! My name is Samantha.\n\
                   \n";
        let voices = parse_say_voices(out);
        assert_eq!(voices.len(), 6);
        assert_eq!(
            voices[3],
            SystemVoice {
                name: "Eddy (English (US))".into(),
                locale: "en_US".into()
            }
        );
        assert_eq!(
            rank_system_voices(&voices, "en"),
            vec!["Ava (Premium)", "Samantha", "Daniel", "Eddy (English (US))"]
        );
        assert_eq!(rank_system_voices(&voices, "fr"), vec!["Amélie"]);
        // No match for the language: fall back to everything usable.
        assert_eq!(rank_system_voices(&voices, "ja").len(), 5);
    }

    #[test]
    fn each_mate_keeps_its_voice() {
        let available: Vec<String> = ["Samantha", "Daniel", "Karen"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let mut prefs = SpeechPrefs::default();
        assert_eq!(
            prefs.voice_for(None, 0, &available).as_deref(),
            Some("Samantha")
        );
        assert_eq!(
            prefs.voice_for(Some("x"), 4, &available).as_deref(),
            Some("Daniel")
        );
        prefs
            .voices
            .insert(voice_key(Some("Research"), 0), "system:Karen".into());
        assert_eq!(
            prefs.voice_for(Some("research"), 0, &available).as_deref(),
            Some("Karen")
        );
        // A choice for another provider, or a voice that's gone, falls back.
        prefs.provider = Provider::Openai;
        assert_eq!(
            prefs
                .voice_for(Some("research"), 0, &["nova".to_string()])
                .as_deref(),
            Some("nova")
        );
        prefs.provider = Provider::System;
        assert_eq!(
            prefs
                .voice_for(Some("research"), 1, &["Daniel".to_string()])
                .as_deref(),
            Some("Daniel")
        );
        assert_eq!(prefs.voice_for(None, 0, &[]), None);
    }

    #[test]
    fn prefs_load_with_defaults_and_clamp() {
        let p: SpeechPrefs = serde_json::from_str(
            r#"{"mode":"always","rate":900,"voices":{"a":"nope","b":"openai:onyx"}}"#,
        )
        .unwrap();
        let p = p.clamped();
        assert_eq!(p.mode, SpeakMode::Always);
        assert_eq!(p.provider, Provider::System);
        assert_eq!(p.rate, MAX_RATE);
        assert_eq!(p.voices.len(), 1);
        let d: SpeechPrefs = serde_json::from_str("{}").unwrap();
        assert_eq!(d, SpeechPrefs::default());
        assert_eq!(speaker_name(Some("pr-bot"), 2), "pr bot");
        assert_eq!(speaker_name(None, 3), "Number 3");
    }
}
