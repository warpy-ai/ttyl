//! The should-I-answer gate (#809, epic #804): before a message is routed
//! or fanned out to a group, `decide(state)` says whether anyone should
//! answer it, and who.
//!
//! The answer is a [`GateDecision`]: `respond`, `who` (a mate, nobody, or
//! wait for the speaker to finish), a `confidence` and a `why`. Low
//! confidence means stay quiet ([`MIN_CONFIDENCE`]). The call sits behind
//! the [`Gate`] trait, so a second backend (Jev, TypeSafe AI's hosted
//! decision model, once we have access) is one more `impl`; [`ClaudeGate`]
//! ships first and asks Haiku through a quick call (core/quick.rs).
//!
//! A gate that fails or times out never silences anyone: callers treat an
//! `Err` as "no gate" and carry on as they did before. Off unless
//! `TTYL_GATE=1`.
//!
//! - The router (core/router.rs): a quiet answer parks the route in the
//!   owner's "asking" list instead of delivering it, so nothing is lost.
//! - Group messages (core/core.rs `send`): delivered held, then released
//!   to the mates the gate names and passed for the others, the same as a
//!   mate's own `pass`. The hold is the fail-open: if the call dies, the
//!   watchdog releases the message at `hold_until`.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde_json::Value;

use super::quick::Ask;
use super::router::{self, Why};
use super::*;

/// Below this the gate stays quiet, unless `TTYL_GATE_MIN_CONFIDENCE` says
/// otherwise.
pub const MIN_CONFIDENCE: f64 = 0.6;
/// The gate's model: a quick call asks for it by alias.
pub const MODEL: &str = "haiku";
/// How long the gate may take, a wait for a quick-call slot included. A
/// group message is held this long, plus [`HOLD_MARGIN`].
pub const DEADLINE: Duration = Duration::from_secs(6);
pub const HOLD_MARGIN: Duration = Duration::from_secs(2);
/// Earlier turns the prompt shows, and the most it quotes of each.
const TURNS: usize = 6;
const TURN_CHARS: usize = 400;
const MESSAGE_CHARS: usize = 2_000;

const SYSTEM: &str = "You decide whether anyone should answer the latest message in a team chat, \
and who. Stay quiet for chatter, thinking aloud, and talk between people that isn't aimed at a \
mate. Answer with one JSON object and nothing else.";

/// Whether the gate is on.
pub fn enabled() -> bool {
    std::env::var("TTYL_GATE").is_ok_and(|v| matches!(v.trim(), "1" | "on" | "true"))
}

fn min_confidence() -> f64 {
    std::env::var("TTYL_GATE_MIN_CONFIDENCE")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| (0.0..=1.0).contains(v))
        .unwrap_or(MIN_CONFIDENCE)
}

/// One mate the gate may pick.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GateMate {
    pub id: String,
    /// What the gate calls it: its name, or `#3`.
    pub name: String,
    pub role: Option<String>,
}

/// One earlier line of the conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Turn {
    pub who: String,
    pub text: String,
}

/// Everything the gate reads.
#[derive(Debug, Clone, Default)]
pub struct GateState {
    /// The last few turns, oldest first.
    pub turns: Vec<Turn>,
    /// Names the message addresses, as written (`@ana`, `ana,`); may be
    /// empty.
    pub addressed: Vec<String>,
    /// The mates that could answer, with their roles.
    pub mates: Vec<GateMate>,
    /// The message itself.
    pub message: String,
}

/// Who answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Who {
    /// This mate's id.
    Mate(String),
    Nobody,
    /// The speaker isn't done; ask again after the next turn.
    Wait,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GateDecision {
    pub respond: bool,
    pub who: Who,
    pub confidence: f64,
    pub why: String,
}

impl GateDecision {
    fn quiet(who: Who, confidence: f64, why: impl Into<String>) -> Self {
        Self {
            respond: false,
            who,
            confidence,
            why: why.into(),
        }
    }
}

pub type GateFuture<'a> = Pin<Box<dyn Future<Output = Result<GateDecision, Why>> + Send + 'a>>;

/// A backend that reads the state and answers. It returns what the model
/// said; [`decide`] applies the confidence floor.
pub trait Gate: Send + Sync {
    fn ask<'a>(&'a self, state: &'a GateState) -> GateFuture<'a>;
}

/// The gate: the backend's answer, with low confidence and an answer that
/// contradicts itself both made quiet. `Err` is the backend failing; the
/// caller carries on without a gate.
pub async fn decide(gate: &dyn Gate, state: &GateState) -> Result<GateDecision, Why> {
    let mut d = gate.ask(state).await?;
    let floor = min_confidence();
    if d.respond && d.confidence < floor {
        d = GateDecision::quiet(
            Who::Nobody,
            d.confidence,
            format!("low confidence ({:.2}): {}", d.confidence, d.why),
        );
    } else if d.respond && !matches!(d.who, Who::Mate(_)) {
        d.respond = false;
    } else if !d.respond && matches!(d.who, Who::Mate(_)) {
        d.who = Who::Nobody;
    }
    Ok(d)
}

/// Haiku through a quick call, run as `lead` (a mate of the project; its
/// profile's auth is the call's).
pub struct ClaudeGate<'a> {
    pub core: &'a Core,
    pub lead: String,
}

impl Gate for ClaudeGate<'_> {
    fn ask<'a>(&'a self, state: &'a GateState) -> GateFuture<'a> {
        Box::pin(async move {
            let answer = self
                .core
                .quick_call(
                    &self.lead,
                    Ask {
                        prompt: prompt(state),
                        system: SYSTEM.into(),
                        model: Some(MODEL.into()),
                        deadline: DEADLINE,
                        warm: true,
                    },
                )
                .await;
            match answer {
                Ok(raw) => parse(&raw, &state.mates),
                Err(e) if e.is_timeout() => Err(Why::Timeout),
                Err(e) => Err(Why::Failed(e.to_string())),
            }
        })
    }
}

// The Jev backend (TypeSafe AI) goes here as a second `impl Gate`, picked
// by [`backend`], once its API is available to us.

fn line(s: &str, max: usize) -> String {
    truncate(&s.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// The prompt for `state`.
pub fn prompt(state: &GateState) -> String {
    let mut out = String::from("Mates who could answer:\n");
    for m in &state.mates {
        let role = m.role.as_deref().map(|r| line(r, 120));
        out += &format!(
            "- {}: {}\n",
            m.name,
            role.as_deref().unwrap_or("no role set")
        );
    }
    if !state.addressed.is_empty() {
        out += &format!("\nThe message names: {}\n", state.addressed.join(", "));
    }
    if !state.turns.is_empty() {
        out += "\nThe last turns, oldest first:\n";
        let skip = state.turns.len().saturating_sub(TURNS);
        for t in &state.turns[skip..] {
            out += &format!("{}: {}\n", t.who, line(&t.text, TURN_CHARS));
        }
    }
    out += &format!(
        "\nThe latest message:\n{}\n\n\
         Answer with one JSON object:\n\
         {{\"respond\": true|false, \"who\": \"<a mate's name>\"|\"nobody\"|\"wait\", \
         \"confidence\": <0 to 1>, \"why\": \"<one short sentence>\"}}\n\
         Rules: respond only when the message wants an answer from a mate, and name the one whose \
         role fits (the one it names, if it names one). \"wait\" means the speaker is mid-thought. \
         When unsure, lower the confidence.",
        truncate(state.message.trim(), MESSAGE_CHARS)
    );
    out
}

/// The gate's answer, against `mates`.
pub fn parse(raw: &str, mates: &[GateMate]) -> Result<GateDecision, Why> {
    let a = router::object(raw)?;
    let respond = a
        .get("respond")
        .and_then(Value::as_bool)
        .ok_or(Why::NotJson)?;
    let confidence = a
        .get("confidence")
        .and_then(Value::as_f64)
        .filter(|c| c.is_finite())
        .ok_or(Why::NotJson)?
        .clamp(0.0, 1.0);
    let why = line(&router::text(a.get("why")), 200);
    let who = match router::text(a.get("who")).trim().to_lowercase().as_str() {
        "wait" => Who::Wait,
        "" | "nobody" | "none" => Who::Nobody,
        name => {
            let name = name.trim_start_matches('@');
            mates
                .iter()
                .find(|m| {
                    m.name.trim_start_matches('#').eq_ignore_ascii_case(name)
                        || m.name.eq_ignore_ascii_case(name)
                })
                .map(|m| Who::Mate(m.id.clone()))
                .ok_or(Why::NoSuchMate)?
        }
    };
    Ok(GateDecision {
        respond,
        who,
        confidence,
        why,
    })
}

/// Names in `text` that start with `@`, as written, without the `@`.
pub fn addressed(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in text.split_whitespace() {
        if let Some(n) = w.strip_prefix('@') {
            let n = n.trim_end_matches(|c: char| !c.is_alphanumeric() && c != '-' && c != '_');
            if !n.is_empty() && !out.iter().any(|o| o.eq_ignore_ascii_case(n)) {
                out.push(n.to_owned());
            }
        }
    }
    out
}

impl Core {
    /// What the gate reads for `message` among mates `ids`: their roles and
    /// the last turns across them.
    pub(super) fn gate_state(&self, inner: &Inner, ids: &[String], message: &str) -> GateState {
        let mates: Vec<GateMate> = ids
            .iter()
            .filter_map(|id| inner.live.get(id))
            .map(|l| GateMate {
                id: l.rec.id.clone(),
                name: l
                    .rec
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("#{}", l.rec.number)),
                role: l.rec.role(),
            })
            .collect();
        let mut turns: Vec<Turn> = Vec::new();
        let marks = vec!["?"; ids.len()].join(",");
        let sql = format!(
            "SELECT mate_id, role, text FROM messages
             WHERE mate_id IN ({marks}) AND kind = 'chat' AND role IN ('user', 'mate')
               AND delivered_at IS NOT NULL
             ORDER BY seq DESC LIMIT ?"
        );
        let rows = inner.db.prepare(&sql).and_then(|mut stmt| {
            let mut args: Vec<rusqlite::types::Value> =
                ids.iter().map(|i| i.clone().into()).collect();
            args.push((TURNS as i64 * 2).into());
            stmt.query_map(rusqlite::params_from_iter(args), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()
        });
        for (mate, role, text) in rows.unwrap_or_default() {
            let who = if role == "user" {
                "Owner".to_owned()
            } else {
                mates
                    .iter()
                    .find(|m| m.id == mate)
                    .map_or_else(|| "a mate".to_owned(), |m| m.name.clone())
            };
            let turn = Turn { who, text };
            // A group message sits in every recipient's box once.
            if !turns.contains(&turn) {
                turns.push(turn);
            }
        }
        turns.truncate(TURNS);
        turns.reverse();
        GateState {
            turns,
            addressed: addressed(message),
            mates,
            message: message.to_owned(),
        }
    }

    /// Asks the gate about `message` among `ids`, run as `lead`. `None`
    /// when the gate is off or failed: the caller carries on without it.
    pub(super) async fn gate(&self, state: &GateState, lead: &str) -> Option<GateDecision> {
        if !enabled() {
            return None;
        }
        let backend = ClaudeGate {
            core: self,
            lead: lead.to_owned(),
        };
        match decide(&backend, state).await {
            Ok(d) => Some(d),
            Err(why) => {
                tracing::warn!("the gate failed, so it stays out of the way: {why}");
                None
            }
        }
    }

    /// A group message that is held while the gate looks at it (`core.rs`
    /// `send`): releases it to the mates the gate names and passes it for
    /// the others. A failed gate releases it to everyone.
    pub(super) async fn gate_group(self: Arc<Self>, group: String, ids: Vec<String>, text: String) {
        let (state, lead) = {
            let inner = self.lock();
            (self.gate_state(&inner, &ids, &text), ids[0].clone())
        };
        let decision = self.gate(&state, &lead).await;
        let mut inner = self.lock();
        let held: Vec<(String, String)> = inner
            .db
            .prepare(
                "SELECT mate_id, id FROM messages
                 WHERE grp = ?1 AND role = 'user' AND delivered_at IS NULL
                   AND hold_until IS NOT NULL",
            )
            .and_then(|mut s| {
                s.query_map([&group], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<_>>()
            })
            .unwrap_or_default();
        let detail = serde_json::json!({
            "group": group,
            "respond": decision.as_ref().map(|d| d.respond),
            "confidence": decision.as_ref().map(|d| d.confidence),
            "why": decision.as_ref().map(|d| d.why.clone()),
        });
        Self::audit(&inner, "gate", None, &detail.to_string());
        for (mate, msg) in held {
            let quiet = match &decision {
                Some(d) if !d.respond => true,
                Some(GateDecision {
                    who: Who::Mate(m), ..
                }) => *m != mate,
                _ => false,
            };
            if quiet {
                let why = decision.as_ref().map(|d| d.why.clone());
                if let Err(e) = self.pass_held(&mut inner, &mate, msg, why) {
                    tracing::warn!("the gate couldn't pass a message for {mate}: {e}");
                }
            } else if let Ok(true) = Self::release_held(&mut inner, &mate, Some(&msg), now_ms()) {
                self.wake(&mut inner, &mate);
                self.refresh(&mut inner, &mate, true);
            }
        }
    }

    /// The gate passes a held group message for `mate_id`, as the mate's
    /// own `pass` would.
    pub(super) fn pass_held(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        msg_id: String,
        why: Option<String>,
    ) -> Result<(), String> {
        // Delivered and answered in one step, only this row: the mate never
        // sees it, so neither the flush nor the wake queue sends it later,
        // and its earlier unanswered messages stay as they were.
        let now = now_ms();
        let n = inner
            .db
            .execute(
                "UPDATE messages SET hold_until = NULL, delivered_at = ?3, answered_at = ?3
                 WHERE id = ?1 AND mate_id = ?2 AND role = 'user' AND delivered_at IS NULL",
                params![msg_id, mate_id, now],
            )
            .map_err(|e| e.to_string())?;
        if n == 1 {
            Self::audit(
                inner,
                "pass",
                Some(mate_id),
                why.as_deref().unwrap_or("gate"),
            );
            self.emit(StreamEvent::Passed {
                mate_id: mate_id.into(),
                msg_id,
            });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mates() -> Vec<GateMate> {
        vec![
            GateMate {
                id: "m1".into(),
                name: "ana".into(),
                role: Some("backend".into()),
            },
            GateMate {
                id: "m2".into(),
                name: "#2".into(),
                role: None,
            },
        ]
    }

    #[test]
    fn parses_a_mate_nobody_and_wait() {
        let d = parse(
            r#"ok {"respond": true, "who": "Ana", "confidence": 0.9, "why": "backend bug"}"#,
            &mates(),
        )
        .unwrap();
        assert_eq!(d.who, Who::Mate("m1".into()));
        assert!(d.respond);
        let d = parse(
            r#"{"respond": false, "who": "wait", "confidence": 0.7, "why": "x"}"#,
            &mates(),
        )
        .unwrap();
        assert_eq!(d.who, Who::Wait);
        let d = parse(
            r#"{"respond": false, "who": "nobody", "confidence": 2, "why": ""}"#,
            &mates(),
        )
        .unwrap();
        assert_eq!(d.confidence, 1.0);
        assert_eq!(d.who, Who::Nobody);
        let d = parse(
            r#"{"respond": true, "who": "@#2", "confidence": 0.8, "why": ""}"#,
            &mates(),
        )
        .unwrap();
        assert_eq!(d.who, Who::Mate("m2".into()));
    }

    #[test]
    fn refuses_a_bad_answer() {
        assert_eq!(parse("sure", &mates()), Err(Why::NoJson));
        assert_eq!(
            parse(
                r#"{"respond": true, "who": "zed", "confidence": 1}"#,
                &mates()
            ),
            Err(Why::NoSuchMate)
        );
        assert_eq!(
            parse(
                r#"{"respond": "yes", "who": "ana", "confidence": 1}"#,
                &mates()
            ),
            Err(Why::NotJson)
        );
        assert_eq!(
            parse(r#"{"respond": true, "who": "ana"}"#, &mates()),
            Err(Why::NotJson)
        );
    }

    struct Fake(Result<GateDecision, Why>);
    impl Gate for Fake {
        fn ask<'a>(&'a self, _: &'a GateState) -> GateFuture<'a> {
            let r = self.0.clone();
            Box::pin(async move { r })
        }
    }

    fn said(respond: bool, who: Who, confidence: f64) -> Fake {
        Fake(Ok(GateDecision {
            respond,
            who,
            confidence,
            why: "r".into(),
        }))
    }

    #[tokio::test]
    async fn low_confidence_stays_quiet() {
        let s = GateState::default();
        let d = decide(&said(true, Who::Mate("m1".into()), 0.3), &s)
            .await
            .unwrap();
        assert!(!d.respond);
        assert_eq!(d.who, Who::Nobody);
        assert!(d.why.starts_with("low confidence"));
        let d = decide(&said(true, Who::Mate("m1".into()), 0.9), &s)
            .await
            .unwrap();
        assert!(d.respond);
    }

    #[tokio::test]
    async fn an_answer_that_contradicts_itself_is_made_consistent() {
        let s = GateState::default();
        let d = decide(&said(true, Who::Nobody, 0.9), &s).await.unwrap();
        assert!(!d.respond);
        let d = decide(&said(false, Who::Mate("m1".into()), 0.9), &s)
            .await
            .unwrap();
        assert_eq!(d.who, Who::Nobody);
    }

    #[tokio::test]
    async fn a_failing_backend_is_an_error_not_a_silence() {
        let r = decide(&Fake(Err(Why::Timeout)), &GateState::default()).await;
        assert_eq!(r, Err(Why::Timeout));
    }

    #[test]
    fn finds_who_a_message_names() {
        assert_eq!(addressed("hey @ana, and @Bob. @ana"), vec!["ana", "Bob"]);
        assert!(addressed("no one here").is_empty());
    }

    #[test]
    fn the_prompt_lists_mates_turns_and_message() {
        let s = GateState {
            turns: (0..9)
                .map(|i| Turn {
                    who: "Owner".into(),
                    text: format!("turn {i}"),
                })
                .collect(),
            addressed: vec!["ana".into()],
            mates: mates(),
            message: "ship it?".into(),
        };
        let p = prompt(&s);
        assert!(p.contains("- ana: backend"));
        assert!(p.contains("- #2: no role set"));
        assert!(p.contains("names: ana"));
        assert!(p.contains("turn 8") && !p.contains("turn 2"));
        assert!(p.contains("ship it?"));
    }
}
