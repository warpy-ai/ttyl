//! The Prototypes board: pages a project tries out side by side, each one
//! drawn and changed by whichever model the owner picks.
//!
//! No mate works on them. A run is one streamed quick call (core/quick.rs):
//! the model gets the page as it stands and what to change, and answers with
//! the new page as text. It has no tools and runs in ttyld's own folder, so
//! it can't touch the project, and every agent works the same way. ttyld
//! loads the page off-screen (preview.rs), gives the model one go at the
//! errors it logs, and keeps the result as the next version of an artifact.
//!
//! A page drawn here belongs to no mate: its artifact has an empty
//! `mate_id`, and it is listed on the board only. A page a mate published
//! can be put on the board too; it stays that mate's, and a version made
//! here is also written to the mate's file.

use super::quick::{Ask, Written};
use super::*;
use sha2::{Digest, Sha256};
use ttyl_api::api::{
    ArtifactAuthor, ArtifactKind, ChangePrototype, ConsoleLevel, NewPrototypes, PatchPrototype,
    PinPrototype, Place, PreviewAnswer, PrototypeRun, PrototypeState, PrototypeView, Theme,
};

/// Runs that go at once; the rest wait. Memory may allow fewer ([`Core::may_draw`]).
const AT_ONCE: usize = 4;
/// Models that may draw one prompt.
const MAX_MODELS: usize = 8;
const MAX_PROMPT_CHARS: usize = 20_000;
/// The largest page a model is given to change.
const MAX_PAGE_BYTES: usize = 400 * 1024;
/// A model answers within this.
const DEADLINE: Duration = Duration::from_secs(20 * 60);
/// How often a waiting run looks for room.
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// Between two prototypes on the board.
const GAP: f64 = 80.0;
/// Earlier requests a model is told of.
const TOLD_RUNS: usize = 12;
const DESKTOP: Place = Place {
    x: 0.0,
    y: 0.0,
    w: 1280,
    h: 800,
};

/// The run going on a prototype now.
pub(super) struct Drawing {
    run: String,
    task: Option<tokio::task::AbortHandle>,
    /// The page as far as it is written.
    page: String,
    /// When it got its room; `None` while it waits.
    started_at: Option<i64>,
    /// Its result is being stored: too late to stop it.
    ending: bool,
}

pub(super) type Drawings = Mutex<HashMap<String, Drawing>>;

/// What a run works from.
struct Job {
    prototype: String,
    run: String,
    workspace: u32,
    model: String,
    prompt: String,
    /// The page it changes; `None` when it draws from nothing.
    page: Option<String>,
    place: Place,
    /// What was asked for before, oldest first.
    earlier: Vec<String>,
}

/// The artifact behind a prototype.
struct Kept {
    id: String,
    mate_id: String,
    source: PathBuf,
    latest: u32,
}

impl Core {
    /// A project's prototypes, oldest first.
    pub fn prototypes(&self, workspace: u32) -> Result<Vec<PrototypeView>> {
        let mut list = views(&self.lock().db, "WHERE workspace_id = ?1", [workspace])?;
        let drawings = self.drawings();
        for p in &mut list {
            p.draft = drawings
                .get(&p.id)
                .filter(|d| !d.page.is_empty())
                .map(|d| d.page.clone());
        }
        Ok(list)
    }

    /// Draws `req.prompt` once per model, side by side.
    pub fn new_prototypes(&self, req: &NewPrototypes) -> Result<Vec<PrototypeView>> {
        let prompt = check_prompt(&req.prompt)?;
        let mut models: Vec<String> = Vec::new();
        for m in &req.models {
            let m = check_model(m)?;
            if !models.contains(&m) {
                models.push(m);
            }
        }
        if models.is_empty() || models.len() > MAX_MODELS {
            return Err(CoreError::BadRequest(format!(
                "pick 1 to {MAX_MODELS} models"
            )));
        }
        workspaces::check_n(req.workspace)?;
        let mut ids = Vec::new();
        {
            let inner = self.lock();
            open_for(&inner, req.workspace)?;
            let mut taken = places(&inner.db, req.workspace)?;
            let mut want = match req.place {
                Some(p) => check_place(p)?,
                None => below(&taken, DESKTOP),
            };
            for _ in &models {
                want = free_spot(&taken, want);
                let id = new_id("p");
                insert(
                    &inner.db,
                    &id,
                    req.workspace,
                    &title_of_prompt(&prompt),
                    want,
                )?;
                taken.push(want);
                ids.push(id);
            }
        }
        for (id, model) in ids.iter().zip(&models) {
            self.start_run(id, model, &prompt, None)?;
        }
        ids.iter().map(|id| self.prototype(id)).collect()
    }

    /// Puts a page a mate published on the board. One that is there already
    /// is answered as it is.
    pub fn pin_prototype(&self, req: &PinPrototype) -> Result<PrototypeView> {
        let a = self.artifact(&req.artifact)?;
        if a.kind != ArtifactKind::Page {
            return Err(CoreError::BadRequest(
                "only a page can go on the board".into(),
            ));
        }
        if a.workspace_id != req.workspace {
            return Err(CoreError::BadRequest(
                "that page is another project's".into(),
            ));
        }
        let inner = self.lock();
        let there: Option<String> = inner
            .db
            .query_row(
                "SELECT id FROM prototypes WHERE artifact_id = ?1",
                [&a.id],
                |r| r.get(0),
            )
            .optional()?;
        let id = match there {
            Some(id) => id,
            None => {
                let taken = places(&inner.db, req.workspace)?;
                let id = new_id("p");
                let at = free_spot(&taken, below(&taken, DESKTOP));
                insert(&inner.db, &id, req.workspace, &a.title, at)?;
                inner.db.execute(
                    "UPDATE prototypes SET artifact_id = ?2 WHERE id = ?1",
                    params![id, a.id],
                )?;
                id
            }
        };
        self.emit_prototype(&inner, &id)
    }

    /// Renames, moves or resizes one.
    pub fn patch_prototype(&self, id: &str, req: &PatchPrototype) -> Result<PrototypeView> {
        let place = req.place.map(check_place).transpose()?;
        let title = match &req.title {
            Some(t) => Some(
                artifacts::clean_title(t)
                    .ok_or_else(|| CoreError::BadRequest("the title is empty".into()))?,
            ),
            None => None,
        };
        let inner = self.lock();
        one(&inner.db, id)?;
        if let Some(p) = place {
            inner.db.execute(
                "UPDATE prototypes SET x = ?2, y = ?3, w = ?4, h = ?5 WHERE id = ?1",
                params![id, p.x, p.y, p.w, p.h],
            )?;
        }
        if let Some(t) = title {
            inner.db.execute(
                "UPDATE prototypes SET title = ?2 WHERE id = ?1",
                params![id, t],
            )?;
        }
        self.emit_prototype(&inner, id)
    }

    /// `req.model` makes the next version, or draws the first one again
    /// where none came out.
    pub fn change_prototype(&self, id: &str, req: &ChangePrototype) -> Result<PrototypeView> {
        let prompt = check_prompt(&req.prompt)?;
        let model = check_model(&req.model)?;
        let p = {
            let inner = self.lock();
            let p = one(&inner.db, id)?;
            open_for(&inner, p.workspace_id)?;
            p
        };
        let base = match (&p.artifact, req.version) {
            (Some(a), v) => Some(v.unwrap_or(a.latest)),
            (None, None) => None,
            (None, Some(_)) => return Err(CoreError::NotFound("no such version".into())),
        };
        self.start_run(id, &model, &prompt, base)?;
        self.prototype(id)
    }

    /// Stops the run going on it. What it wrote so far is dropped.
    pub fn stop_prototype(&self, id: &str) -> Result<PrototypeView> {
        let stopped = {
            let mut drawings = self.drawings();
            match drawings.get(id) {
                Some(d) if !d.ending => drawings.remove(id),
                _ => None,
            }
        };
        if let Some(d) = stopped {
            // Dropping the call kills its worker and all it started.
            if let Some(task) = d.task {
                task.abort();
            }
            self.end_run(&d.run, PrototypeState::Stopped, None, None)?;
        }
        let inner = self.lock();
        self.emit_prototype(&inner, id)
    }

    /// Makes version `n` the newest again.
    pub fn restore_prototype(&self, id: &str, n: u32) -> Result<PrototypeView> {
        let artifact = self
            .prototype(id)?
            .artifact
            .ok_or_else(|| CoreError::NotFound("nothing is drawn yet".into()))?;
        if self.drawings().contains_key(id) {
            return Err(busy());
        }
        let (_, path) = self.artifact_file(&artifact.id, n)?;
        let bytes = std::fs::read(path)?;
        let made = self.keep_page(id, &bytes)?;
        // The run that drew it drew this version too: its label stays right.
        let inner = self.lock();
        copy_run(&inner.db, id, n, id, made)?;
        self.emit_prototype(&inner, id)
    }

    /// The same page beside it, to take another way.
    pub fn copy_prototype(&self, id: &str, n: Option<u32>) -> Result<PrototypeView> {
        let p = self.prototype(id)?;
        let a = p
            .artifact
            .ok_or_else(|| CoreError::NotFound("nothing is drawn yet".into()))?;
        let n = n.unwrap_or(a.latest);
        let (_, path) = self.artifact_file(&a.id, n)?;
        let bytes = std::fs::read(path)?;
        let copy = new_id("p");
        {
            let inner = self.lock();
            let at = Place {
                x: p.place.x + f64::from(p.place.w) + GAP,
                ..p.place
            };
            let at = free_spot(&places(&inner.db, p.workspace_id)?, at);
            insert(&inner.db, &copy, p.workspace_id, &p.title, at)?;
        }
        let made = self.keep_page(&copy, &bytes)?;
        let inner = self.lock();
        copy_run(&inner.db, id, n, &copy, made)?;
        self.emit_prototype(&inner, &copy)
    }

    /// Takes it off the board. A page drawn here goes with its versions; a
    /// mate's stays with the mate.
    pub fn delete_prototype(&self, id: &str) -> Result<()> {
        self.stop_prototype(id)?;
        let p = {
            let inner = self.lock();
            let p = one(&inner.db, id)?;
            inner
                .db
                .execute("DELETE FROM prototypes WHERE id = ?1", [id])?;
            p
        };
        self.emit(StreamEvent::PrototypeRemoved {
            id: id.to_owned(),
            workspace: p.workspace_id,
        });
        match p.artifact {
            Some(a) if a.mate_id.is_empty() => self.delete_artifact(&a.id),
            _ => Ok(()),
        }
    }

    pub fn prototype(&self, id: &str) -> Result<PrototypeView> {
        one(&self.lock().db, id)
    }

    fn drawings(&self) -> MutexGuard<'_, HashMap<String, Drawing>> {
        self.drawings.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit_prototype(&self, inner: &Inner, id: &str) -> Result<PrototypeView> {
        let prototype = one(&inner.db, id)?;
        self.emit(StreamEvent::Prototype {
            prototype: prototype.clone(),
        });
        Ok(prototype)
    }

    /// Records a run and starts it in the background.
    fn start_run(&self, id: &str, model: &str, prompt: &str, base: Option<u32>) -> Result<()> {
        let me = self
            .me
            .get()
            .and_then(std::sync::Weak::upgrade)
            .ok_or_else(|| anyhow::anyhow!("ttyld is stopping"))?;
        let rt = tokio::runtime::Handle::try_current().map_err(anyhow::Error::from)?;
        let p = self.prototype(id)?;
        let page = match (&p.artifact, base) {
            (Some(a), Some(n)) => {
                let (_, path) = self.artifact_file(&a.id, n)?;
                let bytes = std::fs::read(path)?;
                if bytes.len() > MAX_PAGE_BYTES {
                    return Err(CoreError::BadRequest(format!(
                        "this page is too large for a model to change ({} KB; the most is {} KB)",
                        bytes.len() / 1024,
                        MAX_PAGE_BYTES / 1024
                    )));
                }
                Some(String::from_utf8_lossy(&bytes).into_owned())
            }
            _ => None,
        };
        let job = Job {
            prototype: id.to_owned(),
            run: new_id("pr"),
            workspace: p.workspace_id,
            model: model.to_owned(),
            prompt: prompt.to_owned(),
            page,
            place: p.place,
            earlier: lineage(&p.runs, base),
        };
        {
            let mut drawings = self.drawings();
            if drawings.contains_key(id) {
                return Err(busy());
            }
            drawings.insert(
                id.to_owned(),
                Drawing {
                    run: job.run.clone(),
                    task: None,
                    page: String::new(),
                    started_at: None,
                    ending: false,
                },
            );
        }
        let run = job.run.clone();
        let stored = (|| {
            let inner = self.lock();
            inner.db.execute(
                "INSERT INTO prototype_runs (id, prototype_id, model, prompt, base, state, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    run,
                    id,
                    model,
                    prompt,
                    base,
                    PrototypeState::Waiting.as_str(),
                    now_ms()
                ],
            )?;
            self.emit_prototype(&inner, id)
        })();
        if let Err(e) = stored {
            self.drawings().remove(id);
            return Err(e);
        }
        let task = rt.spawn(async move { me.draw(job).await }).abort_handle();
        // It may have been stopped, or have ended, already.
        match self.drawings().get_mut(id).filter(|d| d.run == run) {
            Some(d) => d.task = Some(task),
            None => task.abort(),
        }
        Ok(())
    }

    /// One run, start to end.
    async fn draw(self: Arc<Self>, job: Job) {
        while !self.may_draw(&job) {
            tokio::time::sleep(LOOK_EVERY).await;
        }
        self.step(&job, PrototypeState::Thinking);
        let page = self.write_page(&job).await;
        {
            let mut drawings = self.drawings();
            match drawings.get_mut(&job.prototype) {
                Some(d) if d.run == job.run => d.ending = true,
                _ => return,
            }
        }
        let ended = match page {
            Ok(page) => self
                .keep_page(&job.prototype, page.as_bytes())
                .and_then(|n| {
                    if job.page.is_none() {
                        self.take_title(&job.prototype, &page)?;
                    }
                    self.end_run(&job.run, PrototypeState::Done, None, Some(n))
                }),
            Err(e) => Err(e),
        };
        if let Err(e) = ended {
            let why = match e {
                CoreError::Internal(e) => format!("{e:#}"),
                e => e.to_string(),
            };
            tracing::warn!("prototype {} on {}: {why}", job.prototype, job.model);
            let _ = self.end_run(&job.run, PrototypeState::Failed, Some(&why), None);
        }
        self.drawings().remove(&job.prototype);
        let _ = self.emit_prototype(&self.lock(), &job.prototype);
    }

    /// Whether the run may start its agent now, which takes its room. One
    /// goes whatever else runs, short of critical memory pressure; more, up
    /// to [`AT_ONCE`], only where another mate's session would fit too
    /// (core/cap.rs).
    fn may_draw(&self, job: &Job) -> bool {
        let mates = self
            .lock()
            .live
            .values()
            .filter(|l| !l.rec.is_helper() && !l.closing && l.asleep.is_none())
            .count();
        let mem = self.memory();
        let now = now_ms();
        let mut drawings = self.drawings();
        let started: Vec<i64> = drawings.values().filter_map(|d| d.started_at).collect();
        let fits = if started.is_empty() {
            crate::host::react(mem.pressure).room != crate::host::Room::One
        } else {
            let loading = started.iter().filter(|t| now - **t < cap::LOADING_MS);
            let n = (mates + started.len()) as u32;
            started.len() < AT_ONCE
                && n < cap::cap(&mem, n, loading.count() as u32, cap::setting()).n
        };
        if !fits {
            return false;
        }
        if let Some(d) = drawings
            .get_mut(&job.prototype)
            .filter(|d| d.run == job.run)
        {
            d.started_at = Some(now);
        }
        true
    }

    /// The page the model makes, after one go at the errors it logs.
    async fn write_page(&self, job: &Job) -> Result<String> {
        let asked = request(job);
        let raw = self.ask_model(job, &asked, job.page.as_deref()).await?;
        let page = match read_answer(job.page.as_deref(), &raw) {
            Ok(page) => page,
            Err(why) => {
                // Changes that don't fit the page: the whole of it, then.
                let again = format!(
                    "{asked}\n\nYou answered this once and it couldn't be used: {why}. \
                     Answer again with the whole new file, from <!doctype html> to </html>, \
                     and no SEARCH blocks."
                );
                let raw = self.ask_model(job, &again, None).await?;
                read_answer(None, &raw)
                    .map_err(|why| anyhow::anyhow!("no page came back: {why}"))?
            }
        };
        self.step(job, PrototypeState::Checking);
        let errors = page_errors(&page, job.place.w).await;
        if errors.is_empty() {
            return Ok(page);
        }
        self.step(job, PrototypeState::Fixing);
        let fix = format!(
            "This page logs errors when it loads:\n{errors}\n\nThe file:\n{page}\n\n\
             Mend them and change nothing else. {ANSWER_WITH_BLOCKS}"
        );
        let mended = match self.ask_model(job, &fix, Some(&page)).await {
            Ok(raw) => read_answer(Some(&page), &raw),
            Err(e) => Err(e.to_string()),
        };
        Ok(mended.unwrap_or_else(|why| {
            tracing::info!("prototype {}: kept with its errors: {why}", job.prototype);
            page
        }))
    }

    /// Asks the model, showing the page it writes as it comes. `base` is
    /// what its changes apply to.
    async fn ask_model(&self, job: &Job, prompt: &str, base: Option<&str>) -> Result<String> {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let ask = Ask {
            prompt: prompt.to_owned(),
            system: rules(job.place),
            model: Some(job.model.clone()),
            deadline: DEADLINE,
            warm: false,
        };
        let profile = self.defaults().profile;
        let call = self.quick_write(&profile, job.workspace, ask, tx);
        tokio::pin!(call);
        let mut raw = String::new();
        loop {
            tokio::select! {
                // Every piece it wrote shows before its answer is taken.
                biased;
                Some(line) = rx.recv() => {
                    let Ok(w) = serde_json::from_str::<Written>(&line) else { continue };
                    if w.reset {
                        raw.clear();
                    }
                    if w.append.is_empty() {
                        continue;
                    }
                    raw.push_str(&w.append);
                    self.show_page(job, base, &raw);
                }
                answer = &mut call => return answer,
            }
        }
    }

    /// Sends what changed on the page since the last piece.
    fn show_page(&self, job: &Job, base: Option<&str>, raw: &str) {
        let page = so_far(base, raw);
        let (first, piece) = {
            let mut drawings = self.drawings();
            let Some(d) = drawings
                .get_mut(&job.prototype)
                .filter(|d| d.run == job.run)
            else {
                return;
            };
            let first = d.page.is_empty();
            let piece = page.filter(|p| *p != d.page).map(|p| {
                let same = same_start(&d.page, &p);
                let piece = (p[..same].encode_utf16().count(), p[same..].to_owned());
                d.page = p;
                piece
            });
            (first, piece)
        };
        if first {
            self.step(job, PrototypeState::Writing);
        }
        if let Some((at, append)) = piece {
            self.emit(StreamEvent::PrototypeDraft {
                id: job.prototype.clone(),
                run: job.run.clone(),
                at,
                append,
            });
        }
    }

    /// The run got this far. Nothing is sent when it was there already.
    fn step(&self, job: &Job, state: PrototypeState) {
        let inner = self.lock();
        let moved = inner.db.execute(
            "UPDATE prototype_runs SET state = ?2
             WHERE id = ?1 AND ended_at IS NULL AND state != ?2
               AND NOT (state = 'fixing' AND ?2 = 'writing')",
            params![job.run, state.as_str()],
        );
        if moved.is_ok_and(|n| n > 0) {
            let _ = self.emit_prototype(&inner, &job.prototype);
        }
    }

    fn end_run(
        &self,
        run: &str,
        state: PrototypeState,
        error: Option<&str>,
        version: Option<u32>,
    ) -> Result<()> {
        self.lock().db.execute(
            "UPDATE prototype_runs SET state = ?2, error = ?3, version = ?4, ended_at = ?5
             WHERE id = ?1 AND ended_at IS NULL",
            params![run, state.as_str(), error, version, now_ms()],
        )?;
        Ok(())
    }

    /// A page names itself once drawn, in place of the words it was asked
    /// for with.
    fn take_title(&self, id: &str, page: &str) -> Result<()> {
        let Some(title) = title_in(page) else {
            return Ok(());
        };
        let inner = self.lock();
        inner.db.execute(
            "UPDATE prototypes SET title = ?2 WHERE id = ?1",
            params![id, title],
        )?;
        inner.db.execute(
            "UPDATE artifacts SET title = ?2
             WHERE mate_id = '' AND id = (SELECT artifact_id FROM prototypes WHERE id = ?1)",
            params![id, title],
        )?;
        Ok(())
    }

    /// Stores `bytes` as the prototype's next version, or answers the latest
    /// when it is the same page. The first one makes its artifact.
    fn keep_page(&self, id: &str, bytes: &[u8]) -> Result<u32> {
        if bytes.len() > artifacts::MAX_ARTIFACT_BYTES {
            return Err(CoreError::BadRequest("pages are limited to 25 MB".into()));
        }
        let sha256: String = Sha256::digest(bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let inner = self.lock();
        let p = one(&inner.db, id)?;
        let kept: Option<Kept> = inner
            .db
            .query_row(
                "SELECT a.id, a.mate_id, a.source_path, a.latest FROM artifacts a
                 JOIN prototypes p ON p.artifact_id = a.id WHERE p.id = ?1",
                [id],
                |r| {
                    Ok(Kept {
                        id: r.get(0)?,
                        mate_id: r.get(1)?,
                        source: PathBuf::from(r.get::<_, String>(2)?),
                        latest: r.get(3)?,
                    })
                },
            )
            .optional()?;
        // The message of the version before it, so the artifact stays in the
        // session its mate made it in.
        let (mut msg_id, mut before) = (String::new(), None);
        if let Some(k) = &kept {
            let (sha, msg, path): (Option<String>, String, String) = inner.db.query_row(
                "SELECT sha256, msg_id, path FROM artifact_versions
                 WHERE artifact_id = ?1 AND n = ?2",
                params![k.id, k.latest],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            if sha.as_deref() == Some(sha256.as_str()) {
                return Ok(k.latest);
            }
            msg_id = msg;
            before = std::fs::read(path).ok();
        }
        let artifact = kept.as_ref().map_or_else(|| new_id("a"), |k| k.id.clone());
        let n = kept.as_ref().map_or(1, |k| k.latest + 1);
        let dir = self.cfg.data_dir.join("artifacts").join(&artifact);
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(format!("{n}.html"));
        std::fs::write(&path, bytes)?;
        let now = now_ms();
        let written = (|| {
            let tx = inner.db.unchecked_transaction()?;
            if kept.is_some() {
                tx.execute(
                    "UPDATE artifacts SET latest = ?2, updated_at = ?3 WHERE id = ?1",
                    params![artifact, n, now],
                )?;
            } else {
                tx.execute(
                    "INSERT INTO artifacts (id, mate_id, workspace_id, title, kind, source_path,
                                            latest, created_at, updated_at)
                     VALUES (?1, '', ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        artifact,
                        p.workspace_id,
                        p.title,
                        ArtifactKind::Page.as_str(),
                        format!("prototypes/{id}.html"),
                        n,
                        now
                    ],
                )?;
                tx.execute(
                    "UPDATE prototypes SET artifact_id = ?2 WHERE id = ?1",
                    params![id, artifact],
                )?;
            }
            tx.execute(
                "INSERT INTO artifact_versions (artifact_id, n, path, size, sha256, msg_id,
                                                created_at, author)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    artifact,
                    n,
                    path.display().to_string(),
                    bytes.len() as i64,
                    sha256,
                    msg_id,
                    now,
                    ArtifactAuthor::Mate.as_str()
                ],
            )?;
            let pruned = artifacts::prune(&tx, &artifact)?;
            tx.commit()?;
            Ok::<_, rusqlite::Error>(pruned)
        })();
        match written {
            Ok(pruned) => {
                for p in pruned {
                    let _ = std::fs::remove_file(p);
                }
            }
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                return Err(e.into());
            }
        }
        // The mate goes on from this version, unless its file moved on.
        if let Some(k) = kept.filter(|k| !k.mate_id.is_empty()) {
            if let Some(before) = before {
                artifact_edits::write_source(&k.source, &before, bytes);
            }
        }
        self.emit_artifact(&inner, &artifact)?;
        Ok(n)
    }
}

/// Runs a ttyld that stopped left open.
pub(super) fn interrupt_at_start(db: &Connection, now: i64) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE prototype_runs SET state = ?1, error = ?2, ended_at = ?3
         WHERE ended_at IS NULL",
        params![
            PrototypeState::Failed.as_str(),
            "ttyl restarted before it finished",
            now
        ],
    )?;
    Ok(())
}

fn busy() -> CoreError {
    CoreError::Conflict("a model is working on this prototype; stop it first".into())
}

/// Refuses new work in a project whose daily budget is spent, as its mates
/// are held (core/budget.rs).
fn open_for(inner: &Inner, workspace: u32) -> Result<()> {
    if inner.budget_ws_paused.contains_key(&workspace) {
        return Err(CoreError::Conflict(
            "this project's daily budget is spent".into(),
        ));
    }
    Ok(())
}

fn check_prompt(prompt: &str) -> Result<String> {
    let prompt = prompt.trim();
    if prompt.is_empty() {
        return Err(CoreError::BadRequest("say what it should be".into()));
    }
    if prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(CoreError::BadRequest(format!(
            "requests are limited to {MAX_PROMPT_CHARS} characters"
        )));
    }
    Ok(prompt.to_owned())
}

fn check_place(p: Place) -> Result<Place> {
    let far = |v: f64| !v.is_finite() || v.abs() > 1e6;
    if far(p.x) || far(p.y) || !(240..=3840).contains(&p.w) || !(240..=3840).contains(&p.h) {
        return Err(CoreError::BadRequest(
            "a prototype is 240 to 3840 px wide and high".into(),
        ));
    }
    Ok(p)
}

/// `want`, or the first place right of it that covers nothing.
fn free_spot(taken: &[Place], mut want: Place) -> Place {
    let hits = |a: &Place, b: &Place| {
        a.x < b.x + f64::from(b.w)
            && b.x < a.x + f64::from(a.w)
            && a.y < b.y + f64::from(b.h)
            && b.y < a.y + f64::from(a.h)
    };
    while let Some(t) = taken.iter().find(|t| hits(t, &want)) {
        want.x = t.x + f64::from(t.w) + GAP;
    }
    want
}

/// A row of its own, under everything.
fn below(taken: &[Place], size: Place) -> Place {
    let y = taken
        .iter()
        .map(|p| p.y + f64::from(p.h) + 2.0 * GAP)
        .fold(0.0, f64::max);
    Place { x: 0.0, y, ..size }
}

fn insert(
    db: &Connection,
    id: &str,
    workspace: u32,
    title: &str,
    p: Place,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO prototypes (id, workspace_id, title, x, y, w, h, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![id, workspace, title, p.x, p.y, p.w, p.h, now_ms()],
    )?;
    Ok(())
}

/// Version `n` of `from` is version `made` of `to` now: who drew it goes
/// along.
fn copy_run(db: &Connection, from: &str, n: u32, to: &str, made: u32) -> rusqlite::Result<()> {
    if from == to && n == made {
        return Ok(());
    }
    db.execute(
        "INSERT INTO prototype_runs (id, prototype_id, model, prompt, base, state, version,
                                     created_at, ended_at)
         SELECT ?1, ?2, model, prompt, ?3, state, ?4, ?5, ?5 FROM prototype_runs
         WHERE prototype_id = ?6 AND version = ?7 ORDER BY created_at DESC LIMIT 1",
        params![
            new_id("pr"),
            to,
            (from == to).then_some(n),
            made,
            now_ms(),
            from,
            n
        ],
    )?;
    Ok(())
}

fn places(db: &Connection, workspace: u32) -> rusqlite::Result<Vec<Place>> {
    db.prepare("SELECT x, y, w, h FROM prototypes WHERE workspace_id = ?1")?
        .query_map([workspace], |r| {
            Ok(Place {
                x: r.get(0)?,
                y: r.get(1)?,
                w: r.get(2)?,
                h: r.get(3)?,
            })
        })?
        .collect()
}

fn one(db: &Connection, id: &str) -> Result<PrototypeView> {
    views(db, "WHERE id = ?1", [id])?
        .pop()
        .ok_or_else(|| CoreError::NotFound("no such prototype".into()))
}

/// Prototypes matching `filter` (a `WHERE` clause), oldest first.
fn views(
    db: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<PrototypeView>> {
    let mut out: Vec<(PrototypeView, Option<String>)> = db
        .prepare(&format!(
            "SELECT id, workspace_id, title, x, y, w, h, created_at, artifact_id
             FROM prototypes {filter} ORDER BY created_at, rowid"
        ))?
        .query_map(args, |r| {
            Ok((
                PrototypeView {
                    id: r.get(0)?,
                    workspace_id: r.get(1)?,
                    title: r.get(2)?,
                    place: Place {
                        x: r.get(3)?,
                        y: r.get(4)?,
                        w: r.get(5)?,
                        h: r.get(6)?,
                    },
                    artifact: None,
                    runs: Vec::new(),
                    draft: None,
                    created_at: r.get(7)?,
                },
                r.get(8)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut runs = db.prepare(
        "SELECT id, model, prompt, base, state, error, version, created_at, ended_at
         FROM prototype_runs WHERE prototype_id = ?1 ORDER BY created_at, rowid",
    )?;
    for (p, artifact) in &mut out {
        if let Some(a) = artifact {
            p.artifact = artifacts::views(db, "WHERE id = ?1", [a.as_str()])?.pop();
        }
        p.runs = runs
            .query_map([&p.id], |r| {
                Ok(PrototypeRun {
                    id: r.get(0)?,
                    model: r.get(1)?,
                    prompt: r.get(2)?,
                    base: r.get(3)?,
                    state: PrototypeState::parse(&r.get::<_, String>(4)?),
                    error: r.get(5)?,
                    version: r.get(6)?,
                    created_at: r.get(7)?,
                    ended_at: r.get(8)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
    }
    Ok(out.into_iter().map(|(p, _)| p).collect())
}

/// The requests that led to version `base`, oldest first: going back to an
/// old version leaves out what was asked for after it.
fn lineage(runs: &[PrototypeRun], base: Option<u32>) -> Vec<String> {
    let mut at = base;
    let mut out = Vec::new();
    while let Some(run) = at.and_then(|n| runs.iter().rfind(|r| r.version == Some(n))) {
        if out.last() != Some(&run.prompt) {
            out.push(run.prompt.clone());
        }
        if out.len() == TOLD_RUNS {
            break;
        }
        // Always an older version, so this ends.
        at = run.base.filter(|b| Some(*b) < at);
    }
    out.reverse();
    out
}

// ---- what the model is told ------------------------------------------

const ANSWER_WITH_BLOCKS: &str = "Answer with only the changes, as one or more blocks, each \
exactly like this:\n<<<<<<< SEARCH\nthe exact old lines\n=======\nthe new lines\n>>>>>>> REPLACE\n\
The old lines are copied from the file character for character and appear in it once: take in the \
lines around them when they don't. Keep each block small. When most of the page changes, answer \
with the whole new file instead, from <!doctype html> to </html>.";

/// The page's rules: a prototype has a look of its own, unlike a page a
/// mate publishes (channel/src/tools.ts, `PAGE_RULES`), and the same
/// sandbox.
fn rules(place: Place) -> String {
    format!(
        "You are a product designer who builds prototypes as single HTML files. You have no \
         tools and need none: your answer is the file itself. Write no explanation before or \
         after it, and no code fence.\n\n\
         The design is yours: choose the type, colours, spacing and imagery that suit the \
         product, and commit to them. Avoid the stock look of generated pages. Write real, \
         specific copy, never lorem ipsum. Make the main controls work, with state kept in \
         memory, so the page can be tried and not only looked at. Give the page a short \
         <title> naming the product or the screen.\n\n\
         It is shown {w} by {h} px, a {screen} screen, and may be opened larger: fill the \
         window, lay it out for that size first and let it adapt. Sizing to the viewport is \
         fine. Longer pages scroll.\n\n\
         It runs in a sandbox with no network but this: scripts, styles and fonts load from \
         cdn.jsdelivr.net, cdnjs.cloudflare.com and unpkg.com only, at a pinned version (web \
         fonts: https://cdn.jsdelivr.net/npm/@fontsource/<name>@5/index.css). Google Fonts and \
         remote images are blocked: draw images as inline SVG or CSS. No fetch, no eval or new \
         Function, no localStorage, no form submits, no navigation away; links between screens \
         are handled in the page.",
        w = place.w,
        h = place.h,
        screen = match place.w {
            ..=500 => "phone",
            501..=1000 => "tablet",
            _ => "desktop",
        },
    )
}

/// The question for a run.
fn request(job: &Job) -> String {
    let Some(page) = &job.page else {
        return format!(
            "Draw this prototype. Answer with the whole file, starting with <!doctype html>.\n\n{}",
            job.prompt
        );
    };
    let mut out = String::new();
    if !job.earlier.is_empty() {
        out.push_str("What was asked for so far, oldest first:\n");
        for e in &job.earlier {
            out.push_str(&format!("- {}\n", e.replace('\n', "\n  ")));
        }
        out.push('\n');
    }
    format!(
        "{out}The prototype as it stands:\n{page}\n\nChange it like this and leave the rest as it \
         is:\n{}\n\n{ANSWER_WITH_BLOCKS}",
        job.prompt
    )
}

/// The errors the page logs, a line each; none when this machine can't
/// load it off-screen.
async fn page_errors(page: &str, width: u32) -> String {
    let answer = crate::preview::render_at(
        crate::preview::helper(),
        "prototype.html",
        page.as_bytes(),
        Theme::Light,
        width,
    )
    .await;
    let rendered = match answer {
        Ok(PreviewAnswer::Rendered(r)) => r,
        Ok(PreviewAnswer::Unavailable { .. }) => return String::new(),
        Err(e) => {
            tracing::warn!("couldn't check a prototype: {e}");
            return String::new();
        }
    };
    let mut seen: Vec<String> = Vec::new();
    for e in &rendered.console {
        if e.level != ConsoleLevel::Error {
            continue;
        }
        let at = e.line.map_or_else(String::new, |l| format!("line {l}: "));
        let line = format!("- {at}{}", e.message);
        if !seen.contains(&line) && seen.len() < 20 {
            seen.push(line);
        }
    }
    seen.join("\n")
}

// ---- what the model answers -------------------------------------------

/// The page in a finished answer: `base` with its changes, or a whole file.
fn read_answer(base: Option<&str>, raw: &str) -> std::result::Result<String, String> {
    if let Some(base) = base {
        let (blocks, open) = blocks(raw);
        if open {
            return Err("a SEARCH block isn't closed".into());
        }
        if !blocks.is_empty() {
            let mut page = base.to_owned();
            for (i, b) in blocks.iter().enumerate() {
                page = replace_once(&page, b).map_err(|e| format!("block {}: {e}", i + 1))?;
            }
            return Ok(page);
        }
    }
    let page = page_in(raw).ok_or("the answer has no HTML file in it")?;
    let lower = page.to_ascii_lowercase();
    match lower.rfind("</html>") {
        Some(end) => Ok(page[..end + "</html>".len()].to_owned()),
        // The end tag may be left out, but not when the page was cut short.
        None if lower.matches("<script").count() > lower.matches("</script").count()
            || lower.matches("<style").count() > lower.matches("</style").count() =>
        {
            Err("the page is cut short".into())
        }
        None => Ok(page
            .trim_end()
            .trim_end_matches("```")
            .trim_end()
            .to_owned()),
    }
}

/// The page as far as an unfinished answer goes; `None` before there is
/// any.
fn so_far(base: Option<&str>, raw: &str) -> Option<String> {
    if let Some(base) = base {
        let (blocks, open) = blocks(raw);
        if open || !blocks.is_empty() {
            let mut page = base.to_owned();
            for b in &blocks {
                page = replace_once(&page, b).unwrap_or(page);
            }
            return (!blocks.is_empty()).then_some(page);
        }
    }
    page_in(raw).map(str::to_owned)
}

/// How many bytes `a` and `b` start with in common, whole characters only.
fn same_start(a: &str, b: &str) -> usize {
    a.chars()
        .zip(b.chars())
        .take_while(|(x, y)| x == y)
        .map(|(c, _)| c.len_utf8())
        .sum()
}

/// From where the HTML starts, past any words or fence before it.
fn page_in(raw: &str) -> Option<&str> {
    let lower = raw.to_ascii_lowercase();
    let at = lower
        .find("<!doctype html")
        .or_else(|| lower.find("<html"))
        .or_else(|| lower.find("```html\n").map(|i| i + "```html\n".len()))?;
    Some(&raw[at..])
}

/// The closed SEARCH/REPLACE blocks, and whether the last one is still
/// open. Anything between blocks is passed over.
fn blocks(raw: &str) -> (Vec<(String, String)>, bool) {
    let mut out = Vec::new();
    let mut lines = raw.lines();
    while let Some(line) = lines.next() {
        if line.trim() != "<<<<<<< SEARCH" {
            continue;
        }
        let (mut old, mut new) = (Vec::new(), Vec::new());
        let (mut second, mut closed) = (false, false);
        for l in lines.by_ref() {
            match l.trim() {
                "=======" if !second => second = true,
                ">>>>>>> REPLACE" if second => {
                    closed = true;
                    break;
                }
                _ if second => new.push(l),
                _ => old.push(l),
            }
        }
        if !closed {
            return (out, true);
        }
        out.push((old.join("\n"), new.join("\n")));
    }
    (out, false)
}

fn replace_once(
    page: &str,
    (old, new): &(String, String),
) -> std::result::Result<String, &'static str> {
    if old.trim().is_empty() {
        return Err("it has no old text");
    }
    let Some(at) = page.find(old.as_str()) else {
        return Err("its old text isn't in the file");
    };
    let end = at + old.len();
    if page.rfind(old.as_str()) != Some(at) {
        return Err("its old text is in the file more than once");
    }
    Ok([&page[..at], new, &page[end..]].concat())
}

/// The page's `<title>`.
fn title_in(page: &str) -> Option<String> {
    let lower = page.to_ascii_lowercase();
    let open = lower.find("<title")?;
    let from = open + lower[open..].find('>')? + 1;
    let to = from + lower[from..].find("</title")?;
    let text = page[from..to]
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    artifacts::clean_title(&text)
}

/// A few words of the request, until the page names itself.
fn title_of_prompt(prompt: &str) -> String {
    const MOST: usize = 48;
    let line = prompt.lines().next().unwrap_or_default();
    let mut out = String::new();
    for word in line.split_whitespace() {
        if !out.is_empty() && out.chars().count() + 1 + word.chars().count() > MOST {
            out.push('…');
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out.chars().take(MOST + 1).collect()
}

#[cfg(test)]
mod tests;
