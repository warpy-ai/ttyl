//! The owner's answer to a relayed ask (#717). A mate of a run the router
//! started asked something with options; the router chat shows it as an
//! `ask` line (core/router_chat.rs). The answer goes to that mate as a
//! message from the owner and the line turns `answered`, sent again with the
//! same id.

use ttyl_api::api::{RouterAsked, SendMessage, Targets, Via};

use super::*;

impl Core {
    pub fn answer_ask(&self, n: u32, ask: &str, text: &str) -> Result<RouterAsked> {
        workspaces::check_n(n)?;
        let text = text.trim();
        if text.is_empty() {
            return Err(CoreError::BadRequest("answer something".into()));
        }
        let text = truncate(text, 4_000);
        let (mate_id, steer, elsewhere) = {
            let mut inner = self.lock();
            let mate = router_chat::open_ask(&inner.db, n, ask)?;
            let run = router_chat::ask_run(&inner.db, ask);
            if open_live(&inner, &mate).is_err() {
                // The task it asked about goes on with another mate.
                let handed = run
                    .as_deref()
                    .is_some_and(|r| self.answer_for_gone(&mut inner, &mate, r, &text));
                if !handed {
                    return Err(CoreError::Conflict(format!(
                        "the mate that asked (`{mate}`) is no longer open"
                    )));
                }
                router_chat::answer_ask(&inner.db, ask, &text);
                Self::audit(&inner, "router_ask_answer", Some(&mate), ask);
                drop(inner);
                self.flush_router_chat();
                self.drain_queues();
                return Ok(RouterAsked {
                    state: "answered".into(),
                    mate_id: mate,
                });
            }
            // It may have taken other work since: the answer goes to the
            // session it asked in.
            let session = run.and_then(|r| crew_waits::session_of(&inner.db, &mate, &r));
            let elsewhere =
                session.filter(|s| !crew_claims::in_session(&inner.db, &mate, Some(s.as_str())));
            let steer = router_chat::ask_steer(&inner.db, ask);
            (mate, steer, elsewhere)
        };
        // The Captain asked, as the mate, to allow a change the bounds keep
        // from it (core/steer_rules.rs): the answer is for the Captain.
        if let Some((steer, options)) = steer {
            return self.answer_steer_ask(ask, &mate_id, steer, &options, &text);
        }
        if let Some(session) = elsewhere {
            let mut inner = self.lock();
            Self::engage(&mut inner, &mate_id);
            self.deliver(
                &mut inner,
                &mate_id,
                EventKind::Chat,
                &text,
                &[],
                None,
                None,
                None,
                IntoSession::Session(session),
                None,
                now_ms(),
            )?;
            drop(inner);
            self.switch_due(Some(&mate_id));
        } else {
            self.send(SendMessage {
                targets: Targets {
                    all: false,
                    ids: vec![mate_id.clone()],
                    names: vec![],
                },
                text: text.clone(),
                new_name: None,
                new_workspace: None,
                new_model: None,
                attachments: vec![],
                steer: false,
                at_reset: false,
                via: Some(Via::Box),
                route: None,
                backlog: None,
                idempotency_key: None,
                tone: None,
            })?;
        }
        {
            let inner = self.lock();
            router_chat::answer_ask(&inner.db, ask, &text);
            Self::audit(&inner, "router_ask_answer", Some(&mate_id), ask);
        }
        self.flush_router_chat();
        Ok(RouterAsked {
            state: "answered".into(),
            mate_id,
        })
    }
}

impl Core {
    /// The owner's decision on a blocked-fanout card (#577, #719): `retry`,
    /// `continue` or `cancel`, as `crew_decide` does for the task it is
    /// about. The card turns `decided` with the decision as its answer.
    pub fn decide_fanout(
        &self,
        n: u32,
        card: &str,
        decision: ttyl_api::api::CrewDecision,
    ) -> Result<ttyl_api::api::RouterFanoutDecided> {
        use ttyl_api::api::CrewDecision;
        workspaces::check_n(n)?;
        let task = {
            let inner = self.lock();
            router_chat::open_fanout(&inner.db, n, card)?
        };
        let said = self.crew_decide(&task, decision)?;
        {
            let inner = self.lock();
            let word = match decision {
                CrewDecision::Retry => "retry",
                CrewDecision::Continue => "continue",
                CrewDecision::Cancel => "cancel",
            };
            router_chat::decide_fanout(&inner.db, card, word);
            Self::audit(&inner, "router_fanout_decide", None, card);
        }
        self.flush_router_chat();
        Ok(ttyl_api::api::RouterFanoutDecided {
            state: "decided".into(),
            said,
        })
    }
}
