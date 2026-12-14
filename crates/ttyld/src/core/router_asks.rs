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
        let mate_id = {
            let inner = self.lock();
            let mate = router_chat::open_ask(&inner.db, n, ask)?;
            open_live(&inner, &mate).map_err(|_| {
                CoreError::Conflict(format!("the mate that asked (`{mate}`) is no longer open"))
            })?;
            mate
        };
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
