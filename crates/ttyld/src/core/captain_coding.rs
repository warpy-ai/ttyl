//! An explicit coding turn uses a dedicated mate and its native session. The
//! workspace, worktrees, transcript card and worker message are bound before
//! the turn reaches the worker, so UI navigation has no effect on delivery.

use super::*;
use ttyl_api::api::{RouterArtifactIn, RouterChat, RouterChatSay, TurnChanges};

/// Who decided this coding turn. The owner pressing Code directly sends
/// their own words, so the card opens with them; a turn the Captain decided
/// on in a chat answer follows the owner's message and the Captain's reply,
/// which already say what is being done.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Asked {
    Owner,
    Captain,
}

impl Asked {
    /// The attachments the card's owner line carries, or `None` where there
    /// is no owner line to post.
    pub(super) fn echo(self, attachments: &[Attachment]) -> Option<&[Attachment]> {
        (self == Asked::Owner).then_some(attachments)
    }
}

struct Coder {
    workspace: u32,
    mate: String,
    session: String,
    repos: Vec<PathBuf>,
}

fn read_coder(row: &rusqlite::Row<'_>) -> rusqlite::Result<Coder> {
    let repos: String = row.get(3)?;
    let repos = serde_json::from_str(&repos).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Coder {
        workspace: row.get(0)?,
        mate: row.get(1)?,
        session: row.get(2)?,
        repos,
    })
}

fn coder(db: &Connection, mate: &str) -> rusqlite::Result<Option<Coder>> {
    db.query_row(
        "SELECT workspace, mate_id, session, repos FROM captain_coders WHERE mate_id = ?1",
        [mate],
        read_coder,
    )
    .optional()
}

fn active_coder(db: &Connection, workspace: u32) -> rusqlite::Result<Option<Coder>> {
    db.query_row(
        "SELECT c.workspace, c.mate_id, c.session, c.repos FROM captain_coders c
         JOIN mates m ON m.id = c.mate_id WHERE c.workspace = ?1 AND m.closed_at IS NULL",
        [workspace],
        read_coder,
    )
    .optional()
}

pub(super) fn repos_of(db: &Connection, mate: &str) -> rusqlite::Result<Option<Vec<PathBuf>>> {
    Ok(coder(db, mate)?.map(|c| c.repos))
}

pub(super) fn bind(db: &Connection, rec: &Record, session: &str, repos: &[PathBuf]) -> Result<()> {
    let repos = serde_json::to_string(repos).map_err(|e| CoreError::Internal(e.into()))?;
    db.execute(
        "INSERT INTO captain_coders (workspace, mate_id, session, repos) VALUES (?1, ?2, ?3, ?4)",
        params![rec.workspace, rec.id, session, repos],
    )?;
    Ok(())
}

pub(super) fn is_coder(db: &Connection, id: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM captain_coders WHERE mate_id = ?1",
        [id],
        |_| Ok(()),
    )
    .is_ok()
}

/// Every launch, including a restart, uses the original binding. Profile
/// repositories and directly shared folders are not part of this layout.
pub(super) fn layout(
    db: &Connection,
    id: &str,
    workspace: u32,
    session: Option<&str>,
    dir: &Path,
) -> Result<Option<workspaces::Layout>> {
    let Some(bound) = coder(db, id)? else {
        return Ok(None);
    };
    if bound.workspace != workspace || Some(bound.session.as_str()) != session {
        return Err(CoreError::Conflict(
            "the Captain coding session belongs to its original workspace".into(),
        ));
    }
    let settings = workspaces::Settings {
        worktrees: true,
        ..Default::default()
    };
    Ok(Some(settings.layout(bound.repos, dir)))
}

pub(super) fn check_worktrees(dir: &Path, repos: &[PathBuf]) -> Result<Vec<PathBuf>> {
    repos
        .iter()
        .map(|repo| {
            let path = set::worktree_path(dir, repos, repo);
            if path.is_symlink() || !path.join(".git").is_file() {
                return Err(CoreError::Conflict(format!(
                    "the Captain could not open a worktree for {}",
                    repo.display()
                )));
            }
            Ok(path)
        })
        .collect()
}

pub(super) fn turn_of_card(db: &Connection, card: &str) -> Option<String> {
    db.query_row(
        "SELECT turn FROM captain_turns WHERE card = ?1",
        [card],
        |r| r.get(0),
    )
    .ok()
}

pub(super) fn record(
    db: &Connection,
    workspace: u32,
    mate: &str,
    turn: &str,
    text: &str,
    now: i64,
    echo: Option<&[Attachment]>,
) -> rusqlite::Result<()> {
    let tx = db.unchecked_transaction()?;
    let card = router_chat::post_coding(&tx, workspace, mate, text, now, echo)?;
    tx.execute(
        "INSERT INTO captain_turns (turn, workspace, mate_id, card) VALUES (?1, ?2, ?3, ?4)",
        params![turn, workspace, mate, card],
    )?;
    tx.commit()
}

pub(super) fn reply_is_current(db: &Connection, mate: &str, turn: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM captain_turns t JOIN router_chat c ON c.id = t.card
                       WHERE t.mate_id = ?1 AND t.turn = ?2 AND c.state = 'running')",
        params![mate, turn],
        |r| r.get(0),
    )
}

pub(super) fn finish(
    db: &Connection,
    mate: &str,
    turn: &str,
    state: &str,
    text: &str,
    now: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE router_chat SET state = ?3, text = ?4, state_at = ?5, emitted = 0
         WHERE state = 'running' AND id = (
             SELECT card FROM captain_turns WHERE mate_id = ?1 AND turn = ?2
         )",
        params![mate, turn, state, text, now],
    )?;
    Ok(())
}

fn active_turns(db: &Connection, mate: Option<&str>) -> rusqlite::Result<Vec<(String, String)>> {
    db.prepare(
        "SELECT t.mate_id, t.turn FROM captain_turns t JOIN router_chat c ON c.id = t.card
         WHERE c.state = 'running' AND (?1 IS NULL OR t.mate_id = ?1)",
    )?
    .query_map([mate], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}

fn interrupt(db: &Connection, mate: Option<&str>, text: &str, now: i64) -> rusqlite::Result<()> {
    for (mate, turn) in active_turns(db, mate)? {
        retire_message(db, &turn, now)?;
        finish(db, &mate, &turn, "interrupted", text, now)?;
    }
    Ok(())
}

fn retire_message(db: &Connection, turn: &str, now: i64) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE messages SET answered_at = COALESCE(answered_at, ?2),
         delivered_at = COALESCE(delivered_at, ?2) WHERE id = ?1",
        params![turn, now],
    )?;
    Ok(())
}

pub(super) fn interrupt_at_start(db: &Connection, now: i64) -> rusqlite::Result<()> {
    interrupt(
        db,
        None,
        "Coding was interrupted when ttyld restarted.",
        now,
    )
}

pub(super) fn interrupt_mate(db: &Connection, mate: &str, now: i64) -> rusqlite::Result<()> {
    if is_coder(db, mate) {
        interrupt(db, Some(mate), "The coding worker disconnected.", now)?;
    }
    Ok(())
}

/// Why the Captain cannot take a coding turn in `workspace` on `pick`, or
/// `None` when it can as far as this is knowable before the turn starts.
/// A chat answer uses it to decide whether to offer the Captain the choice
/// at all; the turn itself checks every one of these again, under the lock,
/// as it binds the worker.
pub(super) fn why_not(
    inner: &Inner,
    workspace: u32,
    pick: Option<&ttyl_api::api::RouterPick>,
) -> Option<String> {
    let Some(pick) = pick else {
        return Some("no Captain model is available".into());
    };
    if pick.agent != "claude" {
        return Some("the Captain codes only on a Claude model".into());
    }
    if let Err(e) = check_workspace(inner, workspace) {
        return Some(e.to_string());
    }
    let model = router::model_of(pick);
    if let Err(e) = check_model_in_bounds(&inner.db, workspace, &model) {
        return Some(e.to_string());
    }
    if workspaces::load(&inner.db, workspace)
        .all_repos()
        .is_empty()
    {
        return Some("this workspace has no Git repository".into());
    }
    // The coder already working is what [`Core::run_captain_turn`] refuses
    // most often, and it is the ordinary case: the owner asks for a second
    // change while the first one runs. Without it here the Captain promises
    // to do that one itself, the turn then fails, and the work reaches
    // neither its own session nor a stage.
    if let Some(coder) = active_coder(&inner.db, workspace).ok().flatten() {
        // A bound coder with no worker is one `open_live` would refuse, so
        // it counts as a reason too, not as "nothing bound, go ahead".
        let Some(l) = inner.live.get(&coder.mate) else {
            return Some("the Captain's coding session isn't open".into());
        };
        if !active_turns(&inner.db, Some(&coder.mate))
            .unwrap_or_default()
            .is_empty()
            || sessions::mid_turn(inner, l)
        {
            return Some("the Captain is already coding something here".into());
        }
        if l.session_dead
            .as_deref()
            .is_some_and(|reason| reason != SESSION_ENDED)
        {
            return Some("the Captain's coding worker needs a restart".into());
        }
    }
    None
}

fn check_workspace(inner: &Inner, workspace: u32) -> Result<()> {
    workspaces::check_n(workspace)?;
    if !workspaces::known(&inner.db).contains(&workspace) {
        return Err(CoreError::NotFound(format!("no workspace {workspace}")));
    }
    if !factory::crew_on(&inner.db, workspace) {
        return Err(CoreError::Conflict(
            "turn Crew on to let the Captain code".into(),
        ));
    }
    Ok(())
}

impl Core {
    pub async fn captain_code(
        self: &Arc<Self>,
        workspace: u32,
        req: RouterChatSay,
    ) -> Result<RouterChat> {
        check_workspace(&self.lock(), workspace)?;
        let pick = self
            .router_agent(None)
            .await
            .filter(|pick| pick.agent == "claude")
            .ok_or_else(|| {
                CoreError::Conflict("select a Claude model in the Captain to code directly".into())
            })?;
        let model = router::model_of(&pick);
        let core = self.clone();
        tokio::task::spawn_blocking(move || core.start_captain_turn(workspace, req, &model))
            .await
            .map_err(|e| CoreError::Internal(e.into()))?
    }

    fn start_captain_turn(
        &self,
        workspace: u32,
        req: RouterChatSay,
        model: &str,
    ) -> Result<RouterChat> {
        let text = req.text.trim();
        if text.is_empty() || text.starts_with('/') {
            return Err(CoreError::BadRequest(
                "describe the coding work in a message".into(),
            ));
        }
        let text = truncate(text, 4_000);
        let attached = check_attachments(&req.attachments)?;
        if attached.len() + req.artifacts.len() > MAX_ATTACHMENTS {
            return Err(CoreError::BadRequest(format!(
                "at most {MAX_ATTACHMENTS} attachments per message"
            )));
        }
        self.run_captain_turn(
            workspace,
            &text,
            attached,
            &req.artifacts,
            model,
            Asked::Owner,
        )
    }

    /// Runs one coding turn with the work already in words and its
    /// attachments already checked, whoever decided on it.
    pub(super) fn run_captain_turn(
        &self,
        workspace: u32,
        text: &str,
        mut attached: Vec<Attachment>,
        artifacts: &[RouterArtifactIn],
        model: &str,
        asked: Asked,
    ) -> Result<RouterChat> {
        // Checked here and not only at the owner's entry point: work the
        // Captain wrote itself reaches the worker the same way, and a line
        // opening with `/` would arrive there as a slash command.
        let text = text.trim();
        if text.is_empty() || text.starts_with('/') {
            return Err(CoreError::BadRequest(
                "describe the coding work in a message".into(),
            ));
        }
        let text = truncate(text, 4_000);
        let submission = self
            .captain_coding_start
            .lock()
            .unwrap()
            .entry(workspace)
            .or_default()
            .clone();
        let _start = submission.lock().unwrap();
        let settings = {
            let inner = self.lock();
            check_workspace(&inner, workspace)?;
            check_model_in_bounds(&inner.db, workspace, model)?;
            for artifact in artifacts {
                let (id, version) = match artifact {
                    RouterArtifactIn::Pinned { id, version } => (id, Some(*version)),
                    RouterArtifactIn::Latest(id) => (id, None),
                };
                let file = artifacts::as_attachment(&inner.db, workspace, id, version)?;
                if !attached.iter().any(|a| a.path == file.path) {
                    attached.push(file);
                }
            }
            workspaces::load(&inner.db, workspace)
        };
        let repos = settings.all_repos();
        let (bound, retired) = {
            let mut inner = self.lock();
            check_workspace(&inner, workspace)?;
            if workspaces::load(&inner.db, workspace).launch_part() != settings.launch_part() {
                return Err(CoreError::Conflict(
                    "the workspace changed while preparing the coding turn".into(),
                ));
            }
            if repos.is_empty() {
                return Err(CoreError::Conflict(
                    "add a Git repository to the workspace before coding".into(),
                ));
            }
            match active_coder(&inner.db, workspace)? {
                Some(old) if old.repos != repos => {
                    let worker = open_live(&inner, &old.mate)?;
                    if !active_turns(&inner.db, Some(&old.mate))?.is_empty()
                        || sessions::mid_turn(&inner, worker)
                    {
                        return Err(CoreError::Conflict(
                            "finish or stop the Captain’s current coding turn before using the updated repositories".into(),
                        ));
                    }
                    self.begin_archive(&mut inner, &old.mate)?;
                    (None, Some(old.mate))
                }
                bound => (bound, None),
            }
        };
        if let Some(retired) = retired {
            self.finish_archive(&retired)?;
        }
        let mate = match bound {
            Some(bound) => bound.mate,
            None => {
                self.create_with(
                    CreateMate {
                        workspace: Some(workspace),
                        profile: Some("default".into()),
                        model: Some(model.into()),
                        ..Default::default()
                    },
                    None,
                    Some(&repos),
                )?
                .id
            }
        };
        let received = format!(
            "You are the Captain handling one unassigned task directly for the owner. Work in your own worktrees for this workspace. Keep existing specialist assignments in place. Summarize the result and any checks in your final response.\n\n{text}"
        );
        let mut inner = self.lock();
        check_workspace(&inner, workspace)?;
        let l = open_live(&inner, &mate)?;
        if wrap_up::current_session(&inner.db, &mate)?.as_deref()
            != active_coder(&inner.db, workspace)?
                .as_ref()
                .filter(|c| c.mate == mate)
                .map(|c| c.session.as_str())
            || l.rec.workspace != workspace
        {
            return Err(CoreError::Conflict(
                "the Captain coding session is unavailable".into(),
            ));
        }
        if !active_turns(&inner.db, Some(&mate))?.is_empty() || sessions::mid_turn(&inner, l) {
            return Err(CoreError::Conflict(
                "the Captain already has a coding turn in this workspace".into(),
            ));
        }
        if l.session_dead.is_some() && l.session_dead.as_deref() != Some(SESSION_ENDED) {
            return Err(CoreError::Conflict(
                "restart the Captain coding worker before sending again".into(),
            ));
        }
        if l.rec.model.as_deref() != Some(model) {
            self.write_settings(
                &mut inner,
                &mate,
                &steer::Settings {
                    model: Some(Some(model.to_owned())),
                    ..Default::default()
                },
                Steer::default(),
            )?;
            drop(inner);
            self.restart_with(&mate, |_, _| Ok(Context::Native))?;
            inner = self.lock();
        }
        check_workspace(&inner, workspace)?;
        check_model_in_bounds(&inner.db, workspace, model)?;
        let spec = inner.live[&mate]
            .asleep
            .is_some()
            .then(|| self.prepare_launch(&inner, &inner.live[&mate].rec))
            .transpose()?;
        let dir = self.workspace_of_live(&inner.live[&mate]);
        drop(inner);
        if let Some(spec) = spec {
            factory::ensure_worktrees(&spec);
        } else {
            self.wait_started(&mate, Duration::from_secs(30));
        }
        let roots = check_worktrees(&dir, &repos)?;
        let baseline = self.captain_baseline(&mate, roots)?;
        let mut inner = self.lock();
        check_workspace(&inner, workspace)?;
        check_model_in_bounds(&inner.db, workspace, model)?;
        if workspaces::load(&inner.db, workspace).launch_part() != settings.launch_part() {
            return Err(CoreError::Conflict(
                "the workspace changed while preparing the coding turn".into(),
            ));
        }
        let l = open_live(&inner, &mate)?;
        if let Some(reason) = l
            .session_dead
            .as_deref()
            .filter(|reason| *reason != SESSION_ENDED)
        {
            return Err(CoreError::Conflict(reason.to_owned()));
        }
        self.deliver(
            &mut inner,
            &mate,
            EventKind::Chat,
            &received,
            &attached,
            None,
            None,
            Some(About::Captain(workspace, text, baseline, asked)),
            IntoSession::Current,
            None,
            now_ms(),
        )?;
        drop(inner);
        self.flush_router_chat();
        self.router_chat(workspace)
    }

    pub fn cancel_captain_turn(&self, workspace: u32, turn: &str) -> Result<RouterChat> {
        let mut inner = self.lock();
        let mate = self.captain_turn_mate(&inner, workspace, turn)?;
        if reply_is_current(&inner.db, &mate, turn)? {
            let delivered = inner
                .db
                .query_row(
                    "SELECT delivered_at IS NOT NULL FROM messages WHERE id = ?1",
                    [turn],
                    |r| r.get::<_, bool>(0),
                )
                .optional()?
                .unwrap_or(false);
            if let Some(worker) = inner.live.get(&mate).filter(|l| !l.closing) {
                if delivered {
                    // The worker may have received the message without
                    // starting it yet. Stop covers it if it already started.
                    worker.send(DaemonFrame::Unqueue {
                        msg_id: turn.into(),
                    });
                }
                if !self.stop_turn(&mut inner, &mate, "Stopped", false)? && delivered {
                    inner.live[&mate].send(DaemonFrame::Stop {
                        keep_background: false,
                    });
                }
            }
            let now = now_ms();
            retire_message(&inner.db, turn, now)?;
            if !delivered {
                self.end_undelivered_captain_snapshot(&mate, turn);
            }
            finish(&inner.db, &mate, turn, "canceled", "Coding stopped.", now)?;
        }
        drop(inner);
        self.flush_router_chat();
        self.router_chat(workspace)
    }

    pub fn captain_changes(&self, workspace: u32, turn: &str) -> Result<TurnChanges> {
        let mate = self.captain_turn_mate(&self.lock(), workspace, turn)?;
        if let Some(changes) = self.saved_captain_changes(&mate, turn) {
            return Ok(changes);
        }
        match self.turn_changes(&mate, turn) {
            Err(CoreError::NotFound(_)) => Ok(TurnChanges {
                turn: turn.into(),
                unknown: true,
                ..Default::default()
            }),
            result => result,
        }
    }

    fn captain_turn_mate(&self, inner: &Inner, workspace: u32, turn: &str) -> Result<String> {
        inner
            .db
            .query_row(
                "SELECT mate_id FROM captain_turns WHERE workspace = ?1 AND turn = ?2",
                params![workspace, turn],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound("no coding turn in this workspace".into()))
    }
}

/// A queued turn can outlive a policy change. Check it again before the
/// worker receives it so it can't silently run on a different model.
pub(super) fn check_pending(inner: &Inner, id: &str) -> rusqlite::Result<bool> {
    let l = &inner.live[id];
    let db = &inner.db;
    if !is_coder(db, id) {
        return Ok(true);
    }
    let n = l.rec.workspace;
    if let Err(reason) = check_workspace(inner, n)
        .and_then(|_| check_model_in_bounds(db, n, l.rec.model.as_deref().unwrap_or("claude")))
    {
        interrupt(db, Some(id), &reason.to_string(), now_ms())?;
        return Ok(false);
    }
    Ok(true)
}

fn check_model_in_bounds(db: &Connection, workspace: u32, model: &str) -> Result<()> {
    if bounds::current(db, workspace).is_some_and(|b| !bounds::allowed(&b, Some(model))) {
        return Err(CoreError::Conflict(
            "the selected coding model is outside the crew’s bounds".into(),
        ));
    }
    Ok(())
}
