//! The import: each candidate the owner
//! ticked becomes a project, and its sessions from the last 30 days go to
//! the project's backlog with their history. One import runs at a time, in
//! the background, and says how it goes on the stream. Each session is put
//! in a transaction of its own (`backlog::put`), so an import that stops
//! anywhere converges on the next run. A project with no mate that the
//! import added sessions to then gets a call for its team (core/team.rs),
//! while the next import may run.
//!
//! See docs/SESSION-IMPORT.md for reimport behavior and ACP capabilities.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

use ttyl_api::api::{
    ImportProgress, ImportProject, ImportRequest, ImportState, StreamEvent, TeamCall,
};

use super::backlog::{self, Entry, History, HistoryState, Keep, Put};
use super::scan::{self, Found, ScanConfig, Source, Survey};
use super::{workspaces, Core, CoreError, Result};

/// How far back an import looks.
const RECENT_MS: i64 = 30 * 24 * 3_600_000;
/// Conversations a project takes in one import, the newest.
const MAX_SESSIONS: u32 = 100;
/// Transcript bytes one import reads.
const MAX_READ: u64 = 4 << 30;
/// Projects one request names.
const MAX_PROJECTS: usize = 64;
/// Progress goes out every this many conversations.
const EVERY: u32 = 20;

/// What one project's import did, for the audit.
#[derive(Debug, Default)]
struct Tally {
    added: u32,
    refreshed: u32,
    unchanged: u32,
    taken: u32,
    /// No owner message, or the transcript went away.
    left_out: u32,
    /// An ACP agent couldn't load it: in, with its history to come.
    pending: u32,
    /// The import's reading ran out.
    stopped: bool,
}

impl Tally {
    fn report(&self, progress: &mut ImportProgress) {
        progress.added = self.added;
        progress.refreshed = self.refreshed;
        progress.pending = self.pending;
        progress.left_out = self.left_out;
        progress.unchanged = self.unchanged;
    }

    fn count(&mut self, put: Put) {
        match put {
            Put::New => self.added += 1,
            Put::Refreshed => self.refreshed += 1,
            Put::Unchanged => self.unchanged += 1,
            Put::Taken => self.taken += 1,
        }
    }
}

impl Core {
    /// `POST /v1/import`: checks `req`, then brings its projects in, in
    /// order, in the background, after any import already running.
    pub fn import(self: &Arc<Self>, req: ImportRequest) -> Result<()> {
        if req.projects.is_empty() || req.projects.len() > MAX_PROJECTS {
            return Err(CoreError::BadRequest(format!(
                "name 1 to {MAX_PROJECTS} projects to import"
            )));
        }
        let mut keys = HashSet::new();
        let known = workspaces::known(&self.lock().db);
        for p in &req.projects {
            if p.key.trim().is_empty() || !keys.insert(p.key.as_str()) {
                return Err(CoreError::BadRequest(
                    "each project to import needs a key of its own".into(),
                ));
            }
            if let Some(n) = p.workspace.filter(|n| !known.contains(n)) {
                return Err(CoreError::NotFound(format!("there is no project {n}")));
            }
        }
        let core = Arc::clone(self);
        tokio::spawn(async move {
            let grew = {
                let _one = core.importing.lock().await;
                let cfg = core.listed_config(Arc::clone(&core.agents)).await;
                core.run_import(&req, cfg).await
            };
            core.propose_teams(grew).await;
        });
        Ok(())
    }

    /// Imports `req`'s projects in order, from what a scan with `cfg`
    /// finds. Returns the progress of each project it added sessions to.
    pub(super) async fn run_import(
        self: &Arc<Self>,
        req: &ImportRequest,
        cfg: ScanConfig,
    ) -> Vec<ImportProgress> {
        let since = cfg.now - RECENT_MS;
        let found = tokio::task::spawn_blocking(move || {
            let titles = scan::codex_titles(&cfg);
            (scan::run(&cfg), Arc::new(titles))
        })
        .await;
        let (survey, titles) = match found {
            Ok(found) => found,
            Err(e) => {
                tracing::warn!("the import's scan failed: {e}");
                for p in &req.projects {
                    let mut failed = progress(&p.key, ImportState::Failed);
                    failed.error = Some("the scan failed".into());
                    self.emit(StreamEvent::Import { progress: failed });
                }
                return Vec::new();
            }
        };
        let mut read = 0;
        // Projects this import added sessions to, as their progress ended.
        let mut grew = Vec::new();
        for p in &req.projects {
            let began = Instant::now();
            let read_before = read;
            let mut at = progress(&p.key, ImportState::Running);
            let mut tally = Tally::default();
            let out = self
                .import_project(p, &survey, &titles, since, &mut read, &mut at, &mut tally)
                .await;
            let detail = format!(
                "project {}: {} new, {} refreshed, {} unchanged, {} taken, {} left out, {} pending; \
                 {} bytes read; {} ms{}{}",
                at.workspace.map_or("-".into(), |n| n.to_string()),
                tally.added,
                tally.refreshed,
                tally.unchanged,
                tally.taken,
                tally.left_out,
                tally.pending,
                read - read_before,
                began.elapsed().as_millis(),
                if tally.stopped {
                    "; stopped at the read limit"
                } else {
                    ""
                },
                if out.is_err() { "; failed" } else { "" },
            );
            Self::audit(&self.lock(), "import", None, &detail);
            tally.report(&mut at);
            at.state = match out {
                Ok(()) => ImportState::Done,
                Err(e) => {
                    at.error = Some(e.to_string());
                    ImportState::Failed
                }
            };
            if at.state == ImportState::Done && tally.added > 0 {
                grew.push(at.clone());
            }
            self.emit(StreamEvent::Import { progress: at });
        }
        grew
    }

    /// Each project in `grew` with no mate gets a team to accept (5.7): one
    /// call at a time, after the import is in and the next may start, so
    /// the calls hold up no import and leave the router a slot. A call
    /// checks the project again before it offers anything.
    pub(super) async fn propose_teams(&self, grew: Vec<ImportProgress>) {
        for mut at in grew {
            let Some(n) = at.workspace else { continue };
            match self.wants_team(n) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(e) => {
                    tracing::warn!("couldn't tell whether project {n} wants a team: {e}");
                    continue;
                }
            }
            at.team = Some(TeamCall::Asking);
            self.emit(StreamEvent::Import {
                progress: at.clone(),
            });
            at.team = Some(self.propose_team(n).await);
            self.emit(StreamEvent::Import { progress: at });
        }
    }

    /// One project: the project, then its conversations from `since`,
    /// newest first. `at` is the progress so far.
    #[allow(clippy::too_many_arguments)]
    async fn import_project(
        self: &Arc<Self>,
        p: &ImportProject,
        survey: &Survey,
        titles: &Arc<HashMap<String, String>>,
        since: i64,
        read: &mut u64,
        at: &mut ImportProgress,
        tally: &mut Tally,
    ) -> Result<()> {
        let Some(candidate) = survey.view.candidates.iter().find(|c| c.key == p.key) else {
            return Err(CoreError::NotFound(
                "the scan no longer finds that project".into(),
            ));
        };
        let mut sessions: Vec<&Found> = survey
            .sessions
            .get(&p.key)
            .into_iter()
            .flatten()
            .filter(|f| f.last >= since)
            .collect();
        sessions.sort_by_key(|f| std::cmp::Reverse(f.last));
        let covering = p
            .workspace
            .filter(|n| candidate.workspaces.contains(n))
            .or(candidate.workspace);
        let n = match covering {
            Some(n) => n,
            None => {
                let core = Arc::clone(self);
                let (path, name, chosen) =
                    (candidate.path.clone(), candidate.name.clone(), p.workspace);
                tokio::task::spawn_blocking(move || core.import_into(&path, &name, chosen))
                    .await
                    .map_err(anyhow::Error::from)??
            }
        };
        at.workspace = Some(n);
        at.of = (sessions.len() as u32).min(MAX_SESSIONS);
        self.emit(StreamEvent::Import {
            progress: at.clone(),
        });
        // The ids of the conversations this import went through: a resume
        // or a fork carries its conversation's, and the newest file of a
        // conversation stands for it.
        let mut seen = HashSet::new();
        for f in sessions {
            if at.done == MAX_SESSIONS {
                break;
            }
            let Some(first) = f.folder.as_deref() else {
                continue;
            };
            if seen.contains(&f.native_id) {
                continue;
            }
            let read_one = match &f.source {
                Source::File(path) => {
                    let Some(t) = scan::transcript(path.clone()) else {
                        tally.left_out += 1;
                        continue;
                    };
                    if *read + t.size > MAX_READ {
                        tally.stopped = true;
                        break;
                    }
                    let (agent, first, titles) = (f.agent, first.to_path_buf(), Arc::clone(titles));
                    let path = t.path.clone();
                    let conv = tokio::task::spawn_blocking(move || {
                        scan::conversation(agent, &path, &first, &titles)
                    })
                    .await
                    .map_err(anyhow::Error::from)?;
                    let Ok(conv) = conv else {
                        tally.left_out += 1;
                        continue;
                    };
                    *read += conv.read;
                    if conv.carries.iter().any(|id| seen.contains(id)) {
                        seen.insert(f.native_id.clone());
                        continue;
                    }
                    seen.insert(f.native_id.clone());
                    seen.extend(conv.carries.iter().cloned());
                    Some((
                        Entry {
                            workspace: n,
                            agent: f.agent.id().into(),
                            native_id: f.native_id.clone(),
                            carries: conv.carries,
                            gone: !conv.folder.is_dir(),
                            folder: conv.folder.to_string_lossy().into_owned(),
                            title: conv.title.unwrap_or_default(),
                            source: t.path.to_string_lossy().into_owned(),
                            stamp: t.stamp,
                            last_active: t.last,
                        },
                        conv.history,
                    ))
                }
                Source::Acp { title } => {
                    seen.insert(f.native_id.clone());
                    self.acp_entry(f, first, title.as_deref(), n, tally).await?
                }
            };
            if let Some((mut entry, mut history)) = read_one {
                if history.state != HistoryState::Pending
                    && !history.messages.iter().any(|m| m.owner)
                {
                    tally.left_out += 1;
                    continue;
                }
                if entry.title.trim().is_empty() {
                    entry.title = first_line(&history).unwrap_or_default();
                }
                for m in history.messages.iter_mut().filter(|m| m.at == 0) {
                    m.at = entry.last_active;
                }
                tally.count(self.put_backlog(&entry, &history)?);
            }
            at.done += 1;
            if at.done.is_multiple_of(EVERY) {
                tally.report(at);
                self.emit(StreamEvent::Import {
                    progress: at.clone(),
                });
                // A read that finished before the import awaits it doesn't
                // pause the import, so a run of them could carry it to its
                // end without one. It pauses here, so the stream sends this
                // progress and a stop can cut in before the next session.
                tokio::task::yield_now().await;
            }
        }
        Ok(())
    }

    /// A session an ACP agent listed, with the history its `load` replays.
    /// `None` when the backlog has it at this `updatedAt` already, so it
    /// isn't loaded again. A load that fails brings it in as `pending`.
    async fn acp_entry(
        &self,
        f: &Found,
        folder: &Path,
        title: Option<&str>,
        n: u32,
        tally: &mut Tally,
    ) -> Result<Option<(Entry, History)>> {
        let agent = f.agent.id();
        let stamp = f.last.to_string();
        if !backlog::wanted(&self.lock().db, agent, &f.native_id, &stamp)? {
            tally.unchanged += 1;
            return Ok(None);
        }
        let history = match self.acp_history(agent, &f.native_id, folder).await {
            Ok(replayed) => {
                let mut keep = Keep::default();
                keep.extend(
                    replayed
                        .into_iter()
                        .filter_map(|m| scan::said(m.role == scan::Role::User, &m.text, f.last)),
                );
                keep.done()
            }
            Err(e) => {
                tracing::info!("couldn't load a session of {agent}: {e:#}");
                tally.pending += 1;
                History {
                    messages: Vec::new(),
                    state: HistoryState::Pending,
                }
            }
        };
        Ok(Some((
            Entry {
                workspace: n,
                agent: agent.into(),
                native_id: f.native_id.clone(),
                carries: Vec::new(),
                gone: !folder.is_dir(),
                folder: folder.to_string_lossy().into_owned(),
                title: title.unwrap_or_default().into(),
                source: "acp".into(),
                stamp,
                last_active: f.last,
            },
            history,
        )))
    }
}

fn progress(key: &str, state: ImportState) -> ImportProgress {
    ImportProgress {
        key: key.into(),
        workspace: None,
        state,
        done: 0,
        of: 0,
        added: 0,
        refreshed: 0,
        pending: 0,
        left_out: 0,
        unchanged: 0,
        error: None,
        team: None,
    }
}

/// The first line of the owner's first message, which titles a
/// conversation nobody named.
fn first_line(history: &History) -> Option<String> {
    let first = history.messages.iter().find(|m| m.owner)?;
    first
        .text
        .lines()
        .find(|l| !l.trim().is_empty())
        .map(str::to_owned)
}
