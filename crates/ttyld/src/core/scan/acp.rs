//! The scan's ACP agents (docs/PROJECTS-PHASE-5.md, 5.2): each installed
//! agent that lists its sessions over the Agent Client Protocol
//! (Antigravity, OpenCode, Cursor and the rest) is asked for every session
//! it remembers, and one session's messages can be loaded for the import.
//!
//! The worker asks (`TTYL_SESSIONS=1`, channel/src/sessions.ts), through
//! the quick-call runner on the default profile, in `<data>/scan/`: an
//! agent leaves a log or a project folder for the folder it starts in, and
//! ttyld's own exclusions cover that one. It never starts or prompts a
//! session, and refuses whatever the agent asks. A list names no folder,
//! since Antigravity ignores one: each session's folder goes through the
//! same exclusions and resolution as the files' (scan.rs). An agent the
//! scan reads from files, Gemini CLI among them, is never started
//! ([`Sessions::Files`]).

use std::path::Path;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use ttyl_api::api::ListFailure;

use crate::agents::{self, Catalog, Sessions};
use crate::core::quick::Mode;
use crate::core::{Core, CoreError, Result};

/// How long a list may take.
pub(super) const LIST_DEADLINE: Duration = Duration::from_secs(60);
/// How long a load may take, as T3 gives one.
const LOAD_DEADLINE: Duration = Duration::from_secs(120);
/// The profile the helper runs with.
const PROFILE: &str = "default";

/// What the helper reads on stdin.
#[derive(Serialize)]
struct Request<'a> {
    agent: &'a str,
    #[serde(flatten)]
    op: Op<'a>,
}

#[derive(Serialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Op<'a> {
    List,
    Load { session: &'a str, cwd: &'a str },
}

/// What a list printed.
#[derive(Deserialize)]
struct List {
    /// Whether `initialize` offered `session/list`; nothing was asked when not.
    lists: bool,
    sessions: Vec<Listed>,
}

/// One session as an agent listed it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub(crate) struct Listed {
    pub id: String,
    /// The folder it ran in.
    pub cwd: Option<String>,
    pub title: Option<String>,
    /// Unix ms.
    pub updated_at: Option<i64>,
}

/// One agent's sessions, for the scan to fold in.
#[derive(Debug)]
pub(crate) struct Listing {
    pub agent: &'static str,
    /// Why it couldn't list them, when it couldn't; ttyld's log says more.
    pub sessions: std::result::Result<Vec<Listed>, ListFailure>,
}

/// What a load printed.
#[derive(Deserialize)]
struct Load {
    messages: Vec<Replayed>,
}

/// One message a loaded session replayed, oldest first: the owner's text or
/// the agent's, tool calls left out.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Replayed {
    pub role: Role,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Agent,
}

impl Core {
    /// Every installed agent in `catalog` that lists its sessions, asked
    /// at once and run two at a time, each within `deadline`. What each
    /// one's `initialize` says about listing goes to the catalog, so one
    /// that doesn't list isn't started again until its program changes.
    pub(super) async fn list_acp(&self, catalog: &Catalog, deadline: Duration) -> Vec<Listing> {
        let lists = catalog
            .listers()
            .into_iter()
            .map(|(agent, stamp)| self.list_one(catalog, agent.id, stamp, deadline));
        futures_util::future::join_all(lists)
            .await
            .into_iter()
            .flatten()
            .collect()
    }

    /// What `agent`, program `stamp`, lists within `deadline`. `None` when
    /// its `initialize` offers no list, which the catalog keeps.
    pub(super) async fn list_one(
        &self,
        catalog: &Catalog,
        agent: &'static str,
        stamp: String,
        deadline: Duration,
    ) -> Option<Listing> {
        let sessions = match self.helper::<List>(agent, Op::List, deadline).await {
            Ok(list) => {
                catalog.learn_lists(agent, &stamp, list.lists);
                if !list.lists {
                    return None;
                }
                Ok(list.sessions)
            }
            Err(e) => {
                tracing::info!("couldn't list {agent}'s sessions: {e:#}");
                Err(failure(&e))
            }
        };
        Some(Listing { agent, sessions })
    }

    /// The messages session `session` of ACP agent `agent` replays when
    /// loaded in `folder`, the folder it ran in, for the import (5.3).
    /// Loading changes neither the session nor its place in the agent's
    /// list (one throwaway session measured).
    pub async fn acp_history(
        &self,
        agent: &str,
        session: &str,
        folder: &Path,
    ) -> Result<Vec<Replayed>> {
        if agents::by_id(agent).map(|a| a.sessions) != Some(Sessions::Acp) {
            return Err(CoreError::BadRequest(format!(
                "{agent} isn't an agent ttyl loads sessions from"
            )));
        }
        let cwd = folder
            .to_str()
            .ok_or_else(|| CoreError::BadRequest("the folder isn't UTF-8".into()))?;
        let load: Load = self
            .helper(agent, Op::Load { session, cwd }, LOAD_DEADLINE)
            .await?;
        Ok(load.messages)
    }

    /// Session `id` as ACP agent `agent` lists it now; `None` when it no
    /// longer does. A pickup continues it natively only then (5.4).
    pub(crate) async fn acp_listed(
        &self,
        agent: &str,
        id: &str,
        deadline: Duration,
    ) -> Result<Option<Listed>> {
        let list: List = self.helper(agent, Op::List, deadline).await?;
        Ok(list.sessions.into_iter().find(|s| s.id == id))
    }

    /// Runs the helper once for `agent` and reads what it printed.
    async fn helper<T: DeserializeOwned>(
        &self,
        agent: &str,
        op: Op<'_>,
        deadline: Duration,
    ) -> Result<T> {
        let cmd = self.worker(Mode::Sessions, PROFILE, None)?;
        let input = serde_json::to_vec(&Request { agent, op }).map_err(anyhow::Error::from)?;
        let (line, _) = self
            .run_worker(Mode::Sessions, cmd, &input, deadline)
            .await?;
        serde_json::from_str(&line).map_err(|e| {
            CoreError::Internal(anyhow::Error::from(e).context("the helper's answer isn't JSON"))
        })
    }
}

/// Why a list failed, as the owner can act on it. An agent that wants a
/// sign-in says "auth" somewhere, as the ACP worker reads it
/// (channel/src/acp.ts).
fn failure(e: &CoreError) -> ListFailure {
    if e.is_timeout() {
        return ListFailure::TimedOut;
    }
    let text = format!("{e:#}").to_lowercase();
    let signed_out = [
        "auth",
        "sign in",
        "signed in",
        "log in",
        "logged in",
        "login",
    ]
    .iter()
    .any(|w| text.contains(w));
    if signed_out {
        ListFailure::SignedOut
    } else {
        ListFailure::Failed
    }
}

#[cfg(test)]
mod tests;
