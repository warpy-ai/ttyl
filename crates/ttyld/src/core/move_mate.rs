//! Moving a mate to another host (docs/HOSTS.md, "Moving a mate"):
//!
//! 1. [`Core::export_mate`] (`POST /v1/mates/{id}/export`) on the source host:
//!    waits for any active turn to finish, commits work in progress to the
//!    mate's branch and pushes it, and bundles either the Claude Code JSONL
//!    transcript (for native `--resume`) or a concise handoff summary.
//! 2. [`Core::receive_mate`] (`POST /v1/mates/receive`) on the target host:
//!    creates the mate in the placed workspace, checks out its pushed branches
//!    in fresh worktrees, restores the Claude JSONL + resume file (or queues
//!    the handoff summary for agents that can't resume), and starts the worker.
//! 3. [`Core::close_moved`] (`POST /v1/mates/{id}/archive?quiet=true`) on the
//!    source host: closes the old mate without running a wrap-up turn.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use ttyl_api::api::{ExportMate, ExportedMate, ExportedRepo, MateView, ReceiveMate};

use super::*;

/// How long `export_mate` waits for an active turn to finish before giving up.
const TURN_WAIT_TIMEOUT: Duration = Duration::from_secs(300);
/// Poll interval while waiting for an active turn to end.
const TURN_WAIT_POLL: Duration = Duration::from_millis(100);
/// Largest Claude Code JSONL transcript copied across hosts (32 MiB).
const MAX_TRANSCRIPT_BYTES: u64 = 32 * 1024 * 1024;
/// Maximum characters kept in a fallback handoff summary.
const MAX_SUMMARY_CHARS: usize = 16_000;

impl Core {
    /// Claude Code's config directory (`~/.claude` or `CLAUDE_CONFIG_DIR`),
    /// overridable in tests so parallel tests never race on env vars.
    pub(crate) fn claude_home(&self) -> PathBuf {
        if let Some(p) = self
            .claude_home_override
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            return p;
        }
        crate::paths::claude_home()
    }

    #[cfg(test)]
    pub(crate) fn set_claude_home(&self, path: PathBuf) {
        *self
            .claude_home_override
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(path);
    }

    #[cfg(test)]
    pub(crate) fn test_secret(&self, id: &str) -> String {
        self.lock().live.get(id).unwrap().rec.secret.clone()
    }

    /// `POST /v1/mates/{id}/export`: waits for any active turn to end,
    /// commits & pushes WIP on each worktree, and returns the mate snapshot
    /// (with Claude JSONL transcript when resumable, plus a concise summary).
    pub async fn export_mate(self: &Arc<Self>, id: &str, req: ExportMate) -> Result<ExportedMate> {
        self.export_mate_with_timeout(id, req, TURN_WAIT_TIMEOUT)
            .await
    }

    /// [`Self::export_mate`] with an explicit turn-wait timeout (for tests).
    pub(crate) async fn export_mate_with_timeout(
        self: &Arc<Self>,
        id: &str,
        req: ExportMate,
        wait_limit: Duration,
    ) -> Result<ExportedMate> {
        // 1. Validate mate and wait for any active turn to finish.
        let deadline = Instant::now() + wait_limit;
        loop {
            let active = {
                let inner = self.lock();
                let l = open_live(&inner, id)?;
                if l.rec.parent.is_some() {
                    return Err(CoreError::BadRequest("helpers stay with their mate".into()));
                }
                if let Some(b) = second::open(&inner, id)
                    .into_iter()
                    .find(|b| crew_waits::holds_any(&inner.db, &b.rec.id))
                {
                    return Err(CoreError::Conflict(format!(
                        "{} works beside it and still has a task open",
                        b.label()
                    )));
                }
                matches!(
                    l.derived.status,
                    Status::Running | Status::Stalled | Status::Ask
                ) || sessions::mid_turn(&inner, l)
            };
            if !active {
                break;
            }
            if Instant::now() >= deadline {
                return Err(CoreError::Conflict(
                    "mate is still in a turn; try moving it once the turn finishes".into(),
                ));
            }
            tokio::time::sleep(TURN_WAIT_POLL).await;
        }

        // Wait if worktrees are still being created.
        {
            let me = Arc::clone(self);
            let id_owned = id.to_owned();
            tokio::task::spawn_blocking(move || {
                me.wait_started(&id_owned, Duration::from_secs(30));
            })
            .await
            .map_err(|e| CoreError::Internal(e.into()))?;
        }

        // 2. Read mate metadata, workspace layout, native session id, and summary.
        let (rec, ws_n, agent, native_id, summary) = {
            let inner = self.lock();
            let l = open_live(&inner, id)?;
            let rec = l.rec.clone();
            let ws_n = sessions::runs_in(&inner.db, &rec);
            let agent = crate::agents::agent_of(rec.model.as_deref()).id.to_owned();
            let db_native: Option<String> = inner
                .db
                .query_row(
                    "SELECT s.native_id FROM mates m JOIN sessions s ON s.id = m.session_id
                     WHERE m.id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let file_native = self
                .cfg
                .data_dir
                .join("mates")
                .join(id)
                .join("sdk")
                .join(sessions::resume_file(&agent));
            let native_id = db_native.filter(|s| !s.trim().is_empty()).or_else(|| {
                std::fs::read_to_string(&file_native)
                    .ok()
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
            });
            let title: Option<String> = inner
                .db
                .query_row(
                    "SELECT s.title FROM mates m JOIN sessions s ON s.id = m.session_id
                     WHERE m.id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let transcript_lines = recent_transcript(&inner.db, id, 20)?;
            let summary = build_summary(title.as_deref(), &transcript_lines);
            (rec, ws_n, agent, native_id, summary)
        };

        let (workspace_dir, layout) = self.layout_of(id)?;
        let source_cwd = if layout.cwd.is_dir() {
            layout.cwd.clone()
        } else {
            workspace_dir.clone()
        };
        let target_label = req
            .target_host
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("another host")
            .to_owned();

        // 3. Commit WIP & push branches, and read Claude JSONL transcript off the async thread.
        let id_owned = id.to_owned();
        let claude_home = self.claude_home();
        let agent_clone = agent.clone();
        let native_clone = native_id.clone();
        let cwd_clone = source_cwd.clone();
        let (repos, transcript) = tokio::task::spawn_blocking(move || -> Result<_> {
            let repos = export_repos(&id_owned, &workspace_dir, &layout.repos, &target_label)?;
            let transcript = if agent_clone == "claude" {
                native_clone
                    .as_deref()
                    .filter(|nid| scan::claude::is_uuid(nid))
                    .and_then(|nid| read_claude_transcript(&claude_home, &cwd_clone, nid))
            } else {
                None
            };
            Ok((repos, transcript))
        })
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;

        let native_id = if transcript.is_some() {
            native_id
        } else {
            None
        };

        Ok(ExportedMate {
            name: rec.name,
            profile: rec.profile,
            model: rec.model,
            effort: rec.effort,
            permission_mode: rec.permission_mode,
            role: rec.role,
            workspace: ws_n,
            agent,
            native_id,
            transcript,
            summary,
            repos,
            source_cwd: Some(source_cwd.display().to_string()),
        })
    }

    /// `POST /v1/mates/receive`: creates a mate on this host from an exported
    /// snapshot, checks out its pushed branches in fresh worktrees, restores
    /// its Claude JSONL transcript (`--resume`) or queues a concise handoff
    /// summary, and starts the worker.
    pub async fn receive_mate(self: &Arc<Self>, req: ReceiveMate) -> Result<MateView> {
        workspaces::check_n(req.workspace)?;
        let exp = req.exported;
        let profile = if self.profile_dir(&exp.profile).is_ok() {
            exp.profile.clone()
        } else {
            "default".to_owned()
        };

        let (rec, spec, settled) = {
            let mut inner = self.lock();
            self.room(&inner, None)?;
            let name = match exp.name.as_deref().filter(|n| !n.trim().is_empty()) {
                Some(n) => self.check_name_in(&inner, n, None, [req.workspace]).ok(),
                None => None,
            };
            let model = match exp.model.as_deref().map(str::trim) {
                Some("") | None => None,
                Some(m) => Some(check_model(m)?),
            };
            let now = now_ms();
            let number = pick_number(&inner, now)?;
            let used_slots: HashSet<u32> = inner
                .live
                .values()
                .filter(|l| l.rec.parent.is_none())
                .map(|l| l.rec.slot)
                .collect();
            let slot = (0..).find(|s| !used_slots.contains(s)).unwrap();
            let rec = Record {
                id: new_id("c"),
                number,
                name,
                profile,
                slot,
                secret: new_secret(),
                window: None,
                suggested_name: None,
                suggested_once: false,
                created_at: now,
                workspace: req.workspace,
                model,
                effort: exp.effort.clone(),
                permission_mode: exp.permission_mode,
                parent: None,
                second: false,
                agent_type: None,
                global: false,
                invited: BTreeSet::new(),
                role: None,
                steer: Default::default(),
            };
            if rec.workspace != 1 {
                workspaces::ensure(&inner.db, rec.workspace)?;
            }
            let settled = self.make_room(&mut inner, None)?;
            let session = sessions::start(
                &inner.db,
                &rec,
                rec.workspace,
                rec.created_at,
                sessions::Start::Current,
            )?;
            inner.db.execute(
                "INSERT INTO mates (id, number, name, profile, slot, secret, created_at,
                                    workspace, model, effort, permission_mode, parent_id,
                                    agent_type, session_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                params![
                    rec.id,
                    rec.number,
                    rec.name,
                    rec.profile,
                    rec.slot,
                    rec.secret,
                    rec.created_at,
                    rec.workspace,
                    rec.model,
                    rec.effort,
                    rec.permission_mode.as_str(),
                    rec.parent,
                    rec.agent_type,
                    session
                ],
            )?;
            self.publish_session(&inner, &rec.id)?;
            let spec = self.prepare_launch(&inner, &rec)?;
            let mut live = Live::new(rec.clone(), now);
            live.starting = true;
            inner.live.insert(rec.id.clone(), live);
            // set_role looks the mate up in `live`, so it runs after the insert.
            if let Some(role) = exp.role.as_deref() {
                let _ = Self::set_role(&mut inner, &rec.id, role);
            }
            (rec, spec, settled)
        };

        if let Some(id) = settled {
            self.engine.stop(&id);
        }

        // Prepare worktrees, check out pushed branches, and restore transcript off the async thread.
        let claude_home = self.claude_home();
        let repos_to_checkout = exp.repos.clone();
        let can_resume = exp.agent == "claude"
            && exp.native_id.as_deref().is_some_and(scan::claude::is_uuid)
            && exp.transcript.is_some();
        let native_id = exp.native_id.clone();
        let transcript = exp.transcript.clone();
        let source_cwd = exp.source_cwd.clone();
        let spec_for_setup = spec.clone();

        let setup_res = tokio::task::spawn_blocking(move || -> Result<PathBuf> {
            factory::ensure_worktrees(&spec_for_setup);
            checkout_exported_repos(
                &spec_for_setup.workspace,
                &spec_for_setup.repos,
                &repos_to_checkout,
            )?;
            if spec_for_setup.repos.len() > 1 {
                set::write_files(
                    &spec_for_setup.workspace,
                    &spec_for_setup.repos,
                    &spec_for_setup.shared,
                    spec_for_setup.owner_dir.as_deref(),
                );
            }
            let target_cwd = if spec_for_setup.cwd.is_dir() {
                spec_for_setup.cwd.clone()
            } else {
                spec_for_setup.workspace.clone()
            };
            if can_resume {
                if let (Some(nid), Some(jsonl)) = (native_id.as_deref(), transcript.as_deref()) {
                    install_claude_transcript(
                        &claude_home,
                        &spec_for_setup.sdk_home,
                        &target_cwd,
                        source_cwd.as_deref(),
                        nid,
                        jsonl,
                    )?;
                }
            } else {
                // Ensure no stale resume file exists so the agent starts fresh.
                let resume_path = spec_for_setup
                    .sdk_home
                    .join(sessions::resume_file(&exp.agent));
                let _ = std::fs::remove_file(resume_path);
            }
            Ok(target_cwd)
        })
        .await
        .map_err(|e| CoreError::Internal(e.into()))?;

        let target_cwd = match setup_res {
            Ok(cwd) => cwd,
            Err(e) => {
                // Roll back the half-created mate so the target host stays clean.
                let _ = self.close_moved(&rec.id);
                return Err(e);
            }
        };

        // Update DB session metadata, queue fallback summary if needed, and record visible system note.
        {
            let mut inner = self.lock();
            if can_resume {
                if let Some(nid) = exp.native_id.as_deref() {
                    let _ = inner.db.execute(
                        "UPDATE sessions SET native_id = ?2, cwd = ?3
                         WHERE id = (SELECT session_id FROM mates WHERE id = ?1)",
                        params![rec.id, nid, target_cwd.display().to_string()],
                    );
                    let _ = inner.db.execute(
                        "INSERT OR IGNORE INTO native_ids (agent, native_id) VALUES ('claude', ?1)",
                        [nid],
                    );
                }
                let _ = insert_message(
                    &mut inner,
                    &rec.id,
                    Role::System,
                    EventKind::System,
                    &format!("Moved from {} (session resumed).", req.from_host),
                    None,
                    None,
                    None,
                );
            } else {
                let mut intro = format!(
                    "You were moved from {} to this host. Your previous session could not be \
                     resumed natively.",
                    req.from_host
                );
                if !exp.repos.is_empty() {
                    let branches: Vec<String> = exp
                        .repos
                        .iter()
                        .map(|r| {
                            if r.wip_commit {
                                format!("{} (with WIP commit)", r.branch)
                            } else {
                                r.branch.clone()
                            }
                        })
                        .collect();
                    intro.push_str(&format!(
                        " Checked out branch(es): {}.",
                        branches.join(", ")
                    ));
                }
                match exp.summary.as_deref().filter(|s| !s.trim().is_empty()) {
                    Some(summary) => {
                        let _ = queue_history(&mut inner, &rec.id, summary, &intro);
                    }
                    None => {
                        let _ = queue_note(&mut inner, &rec.id, &intro);
                    }
                }
                let _ = insert_message(
                    &mut inner,
                    &rec.id,
                    Role::System,
                    EventKind::System,
                    &format!(
                        "Moved from {} (started fresh with handoff summary).",
                        req.from_host
                    ),
                    None,
                    None,
                    None,
                );
            }
            Self::audit(&inner, "mate_receive", Some(&rec.id), &req.from_host);
        }

        // Start the worker now that worktrees, branch checkout, and transcript/summary are ready.
        let me = Arc::clone(self);
        let spec_for_engine = spec.clone();
        std::thread::spawn(move || {
            let fallback;
            let launch = if spec_for_engine.cwd.is_dir() {
                &spec_for_engine
            } else {
                let mut s = spec_for_engine.clone();
                s.add_dirs.retain(|d| *d != s.workspace);
                s.cwd = s.workspace.clone();
                fallback = s;
                &fallback
            };
            let started = me.engine.start(launch);
            if let Some(l) = me.lock().live.get_mut(&launch.mate_id) {
                l.starting = false;
            }
            me.started.notify_all();
            if let Err(e) = started {
                me.mark_dead(
                    &launch.mate_id,
                    format!("could not start the moved session: {e:#}"),
                );
            }
        });

        let mut inner = self.lock();
        self.refresh(&mut inner, &rec.id, true);
        let l = open_live(&inner, &rec.id)?;
        Ok(Self::view(&inner, l))
    }

    /// Closes a mate immediately without running a wrap-up turn (used on the
    /// old host after a successful move to another host).
    pub fn close_moved(&self, id: &str) -> Result<()> {
        self.begin_archive(&mut self.lock(), id)?;
        self.terms.close_mate(id, &self.events);
        self.emit(StreamEvent::MateClosed { id: id.into() });
        let helpers = Self::helpers_of(&self.lock(), id);
        for h in helpers {
            let _ = self.close_moved(&h);
        }
        self.finish_close(id);
        Ok(())
    }
}

// ---- git helpers ----------------------------------------------------------

fn run_git(dir: &Path, args: &[&str]) -> std::result::Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(|e| format!("git {} failed: {e}", args.join(" ")))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(format!("git {} failed: {detail}", args.join(" ")))
    }
}

/// Commits WIP (if dirty) and pushes each of the mate's worktrees to `origin`.
fn export_repos(
    mate_id: &str,
    workspace_dir: &Path,
    repos: &[PathBuf],
    target_host: &str,
) -> Result<Vec<ExportedRepo>> {
    let names = set::folder_names(repos);
    let mut exported = Vec::new();
    for (repo_source, folder) in repos.iter().zip(names) {
        let wt = workspace_dir.join(&folder);
        if !wt.join(".git").exists() {
            continue;
        }
        let raw_origin = sources::origin_url(&wt)
            .or_else(|| sources::origin_url(repo_source))
            .ok_or_else(|| {
                CoreError::Conflict(format!(
                    "{folder} has no origin remote, so this mate cannot be moved to another host"
                ))
            })?;
        let origin = sources::strip_credentials(&raw_origin);
        let current_branch = run_git(&wt, &["branch", "--show-current"]).unwrap_or_default();
        let default_br = set::default_branch(repo_source).unwrap_or_else(|| "main".into());
        let dirty = !run_git(&wt, &["status", "--porcelain"])
            .unwrap_or_default()
            .is_empty();

        let on_detached_or_default = current_branch.is_empty() || current_branch == default_br;
        let ahead_of_origin = on_detached_or_default && {
            let head = run_git(&wt, &["rev-parse", "HEAD"]).ok();
            let orig = run_git(&wt, &["rev-parse", &format!("origin/{default_br}")]).ok();
            head.is_some() && head != orig
        };

        let (branch, needs_push) = if on_detached_or_default && (dirty || ahead_of_origin) {
            let b = format!("ttyl/move-{mate_id}");
            run_git(&wt, &["checkout", "-B", &b]).map_err(CoreError::Conflict)?;
            (b, true)
        } else if on_detached_or_default {
            (default_br.clone(), false)
        } else {
            (current_branch, true)
        };

        let mut wip_commit = false;
        if dirty {
            run_git(&wt, &["add", "-A"]).map_err(CoreError::Conflict)?;
            let msg = format!("WIP: move mate to {target_host}");
            run_git(
                &wt,
                &[
                    "-c",
                    "user.name=ttyl",
                    "-c",
                    "user.email=ttyl@local",
                    "commit",
                    "--no-verify",
                    "-m",
                    &msg,
                ],
            )
            .map_err(CoreError::Conflict)?;
            wip_commit = true;
        }

        if needs_push || wip_commit {
            let refspec = format!("HEAD:refs/heads/{branch}");
            run_git(&wt, &["push", "-u", "origin", &refspec]).map_err(|e| {
                CoreError::Conflict(format!("couldn't push branch {branch} in {folder}: {e}"))
            })?;
        }

        exported.push(ExportedRepo {
            origin,
            branch,
            wip_commit,
        });
    }
    Ok(exported)
}

/// Checks out each exported branch in the matching worktree on the target host.
fn checkout_exported_repos(
    workspace_dir: &Path,
    repos: &[PathBuf],
    exported: &[ExportedRepo],
) -> Result<()> {
    if exported.is_empty() {
        return Ok(());
    }
    let names = set::folder_names(repos);
    let mut by_key: Vec<(String, PathBuf)> = Vec::new();
    for (repo_source, folder) in repos.iter().zip(names) {
        let wt = workspace_dir.join(&folder);
        if !wt.join(".git").exists() {
            continue;
        }
        let key = sources::origin_url(&wt)
            .or_else(|| sources::origin_url(repo_source))
            .and_then(|u| sources::repo_key(&u));
        if let Some(k) = key {
            by_key.push((k, wt));
        }
    }
    for er in exported {
        if !valid_branch_name(&er.branch) {
            return Err(CoreError::BadRequest(format!(
                "invalid branch name {:?}",
                er.branch
            )));
        }
    }
    for er in exported {
        let target_key = sources::repo_key(&er.origin).unwrap_or_else(|| er.origin.clone());
        let wt = by_key
            .iter()
            .find(|(k, _)| *k == target_key)
            .or_else(|| {
                // Fallback when origin is a local path (tests) and there is only one repo.
                (by_key.len() == 1 && exported.len() == 1).then(|| &by_key[0])
            })
            .map(|(_, p)| p);
        let Some(wt) = wt else {
            return Err(CoreError::Conflict(format!(
                "no worktree on target host matches repository {}",
                er.origin
            )));
        };
        let fetch_refspec = format!("+refs/heads/{0}:refs/remotes/origin/{0}", er.branch);
        run_git(wt, &["fetch", "origin", &fetch_refspec]).map_err(|e| {
            CoreError::Conflict(format!(
                "couldn't fetch branch {} on target: {e}",
                er.branch
            ))
        })?;
        let remote_ref = format!("origin/{}", er.branch);
        if let Err(e) = run_git(wt, &["checkout", "-B", &er.branch, &remote_ref]) {
            if e.contains("already used by worktree") || e.contains("already checked out") {
                run_git(wt, &["checkout", "--detach", &remote_ref]).map_err(|e2| {
                    CoreError::Conflict(format!(
                        "couldn't check out branch {} on target: {e2}",
                        er.branch
                    ))
                })?;
            } else {
                return Err(CoreError::Conflict(format!(
                    "couldn't check out branch {} on target: {e}",
                    er.branch
                )));
            }
        }
    }
    Ok(())
}

// ---- transcript & summary helpers -----------------------------------------

/// Reads a Claude Code session JSONL file from `<claude_home>/projects/<slug>/<nid>.jsonl`.
pub(crate) fn read_claude_transcript(
    claude_home: &Path,
    cwd: &Path,
    native_id: &str,
) -> Option<String> {
    let filename = format!("{native_id}.jsonl");
    let projects = claude_home.join("projects");
    let mut candidates = vec![projects.join(scan::claude::slug(cwd)).join(&filename)];
    if let Ok(canon) = std::fs::canonicalize(cwd) {
        let p = projects.join(scan::claude::slug(&canon)).join(&filename);
        if !candidates.contains(&p) {
            candidates.push(p);
        }
    }
    let found = candidates.into_iter().find(|p| p.is_file()).or_else(|| {
        std::fs::read_dir(&projects)
            .ok()?
            .flatten()
            .map(|e| e.path().join(&filename))
            .find(|p| p.is_file())
    })?;
    let meta = std::fs::metadata(&found).ok()?;
    if meta.len() == 0 || meta.len() > MAX_TRANSCRIPT_BYTES {
        return None;
    }
    std::fs::read_to_string(&found).ok()
}

/// Writes the Claude Code JSONL transcript under `target_cwd`'s slug and writes
/// the `session` resume file in `sdk_home` so the worker starts with `--resume`.
pub(crate) fn install_claude_transcript(
    claude_home: &Path,
    sdk_home: &Path,
    target_cwd: &Path,
    source_cwd: Option<&str>,
    native_id: &str,
    jsonl: &str,
) -> Result<()> {
    let target_str = target_cwd.display().to_string();
    let rewritten = match source_cwd {
        Some(old) if old != target_str => rewrite_jsonl_cwd(jsonl, old, &target_str),
        _ => jsonl.to_owned(),
    };
    let project_dir = claude_home
        .join("projects")
        .join(scan::claude::slug(target_cwd));
    std::fs::create_dir_all(&project_dir)?;
    let dest = project_dir.join(format!("{native_id}.jsonl"));
    write_private(&dest, &rewritten)?;
    std::fs::create_dir_all(sdk_home)?;
    write_private(&sdk_home.join(sessions::resume_file("claude")), native_id)?;
    Ok(())
}

/// Rewrites the top-level `"cwd"` field on JSONL records whose `"cwd"` matches
/// `old_cwd`, leaving all other lines untouched.
pub(crate) fn rewrite_jsonl_cwd(jsonl: &str, old_cwd: &str, new_cwd: &str) -> String {
    let mut out = String::with_capacity(jsonl.len());
    for line in jsonl.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        let ending = &line[trimmed.len()..];
        if trimmed.contains("\"cwd\"") {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(trimmed) {
                if v.get("cwd").and_then(|c| c.as_str()) == Some(old_cwd) {
                    v["cwd"] = serde_json::Value::String(new_cwd.to_owned());
                    if let Ok(s) = serde_json::to_string(&v) {
                        out.push_str(&s);
                        out.push_str(ending);
                        continue;
                    }
                }
            }
        }
        out.push_str(line);
    }
    out
}

/// Builds a concise handoff summary from the session title and recent messages.
pub(crate) fn build_summary(title: Option<&str>, recent: &str) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(t) = title
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "New session")
    {
        parts.push(format!("Session: {t}"));
    }
    let trimmed = recent.trim();
    if !trimmed.is_empty() {
        parts.push(trimmed.to_owned());
    }
    if parts.is_empty() {
        return None;
    }
    let full = parts.join("\n\n");
    if full.chars().count() <= MAX_SUMMARY_CHARS {
        Some(full)
    } else {
        // Keep the most recent tail of the conversation.
        let keep: String = full
            .chars()
            .rev()
            .take(MAX_SUMMARY_CHARS)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        Some(format!("…\n{keep}"))
    }
}

/// A branch name safe to hand to git as a ref: no leading `-`, no whitespace,
/// control characters or ref-syntax characters, and none of git's reserved shapes.
fn valid_branch_name(b: &str) -> bool {
    !b.is_empty()
        && !b.starts_with(['-', '/'])
        && !b.ends_with(['/', '.'])
        && !b.ends_with(".lock")
        && !b.contains("..")
        && !b.contains("//")
        && !b.contains("@{")
        && b != "@"
        && !b
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "~^:?*[\\".contains(c))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrite_jsonl_cwd_updates_matching_lines_only() {
        let input = concat!(
            "{\"type\":\"user\",\"cwd\":\"/old/wt\",\"text\":\"hi\"}\n",
            "{\"type\":\"assistant\",\"cwd\":\"/other/dir\",\"text\":\"ok\"}\n",
            "not-json-line\n",
            "{\"type\":\"user\",\"cwd\":\"/old/wt\",\"text\":\"bye\"}\r\n"
        );
        let out = rewrite_jsonl_cwd(input, "/old/wt", "/new/wt");
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[0].contains("\"/new/wt\""));
        assert!(lines[1].contains("\"/other/dir\""));
        assert_eq!(lines[2], "not-json-line");
        assert!(lines[3].contains("\"/new/wt\""));
    }

    #[test]
    fn build_summary_formats_title_and_truncates_tail() {
        assert_eq!(build_summary(None, "   "), None);
        assert_eq!(build_summary(Some("New session"), ""), None);
        let s = build_summary(Some("Fix auth"), "Owner: hello\n\nYou: hi").unwrap();
        assert!(s.starts_with("Session: Fix auth\n\nOwner: hello"));

        let huge = "a".repeat(MAX_SUMMARY_CHARS + 500) + "TAIL_MARKER";
        let truncated = build_summary(None, &huge).unwrap();
        assert!(truncated.starts_with("…\n"));
        assert!(truncated.ends_with("TAIL_MARKER"));
    }

    #[test]
    fn claude_transcript_read_and_install_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let src_claude = tmp.path().join("src-claude");
        let dst_claude = tmp.path().join("dst-claude");
        let dst_sdk = tmp.path().join("dst-sdk");
        let src_cwd = tmp.path().join("mac/wt");
        let dst_cwd = tmp.path().join("linux/wt");
        std::fs::create_dir_all(&src_cwd).unwrap();
        std::fs::create_dir_all(&dst_cwd).unwrap();

        let uuid = "12345678-1234-1234-1234-123456789abc";
        let src_proj = src_claude
            .join("projects")
            .join(scan::claude::slug(&src_cwd));
        std::fs::create_dir_all(&src_proj).unwrap();
        let jsonl = format!(
            "{}\n",
            serde_json::json!({"type": "user", "cwd": src_cwd.display().to_string(), "sessionId": uuid})
        );
        std::fs::write(src_proj.join(format!("{uuid}.jsonl")), &jsonl).unwrap();

        let read = read_claude_transcript(&src_claude, &src_cwd, uuid).expect("read transcript");
        assert_eq!(read, jsonl);

        install_claude_transcript(
            &dst_claude,
            &dst_sdk,
            &dst_cwd,
            Some(&src_cwd.display().to_string()),
            uuid,
            &read,
        )
        .unwrap();

        let dst_file = dst_claude
            .join("projects")
            .join(scan::claude::slug(&dst_cwd))
            .join(format!("{uuid}.jsonl"));
        let installed = std::fs::read_to_string(&dst_file).unwrap();
        // JSON escapes Windows backslashes, so compare the parsed `cwd`.
        let cwds: Vec<String> = installed
            .lines()
            .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
            .filter_map(|v| v.get("cwd").and_then(|c| c.as_str()).map(str::to_owned))
            .collect();
        assert!(cwds.contains(&dst_cwd.display().to_string()));
        assert!(!cwds.contains(&src_cwd.display().to_string()));
        assert_eq!(
            std::fs::read_to_string(dst_sdk.join("session")).unwrap(),
            uuid
        );
    }

    #[test]
    fn branch_names_that_git_would_read_as_options_or_refs_are_refused() {
        for ok in ["main", "feat/move-mate", "release-1.2"] {
            assert!(valid_branch_name(ok), "{ok}");
        }
        for bad in [
            "", "-D", "/x", "x/", "x.", "a.lock", "a..b", "a//b", "a@{1}", "@", "a b", "a\tb",
            "a~1", "a^", "a:b", "a?", "a*", "a[", "a\\b",
        ] {
            assert!(!valid_branch_name(bad), "{bad:?}");
        }
    }
}
