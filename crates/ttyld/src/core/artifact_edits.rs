//! The owner's side of a doc artifact (docs/ARTIFACTS-PHASE-3.md, C6): an
//! edit becomes the next version, written by the owner, and a comment
//! pins a note to one line of a version. Either one reaches the mate that
//! made the doc as an owner message, through the same path as anything
//! typed in its box, so Claude, Codex and ACP mates all get it. Comments
//! within [`COMMENT_BATCH_MS`] of the first unsent one go out together.
//!
//! The edit is also written to the doc's source file, so the mate's next
//! change starts from it, but only while that file still holds the version
//! the owner edited. A file the mate changed since (not yet published),
//! removed or replaced with a link is left alone, and the message says so:
//! the diff it carries is what the mate applies.

use super::artifacts::Made;
use super::*;
use std::fmt::Write as _;
use ttyl_api::api::{AddComment, ArtifactAuthor, ArtifactComment, ArtifactView};

/// How long the first unsent comment on a doc waits for more.
pub const COMMENT_BATCH_MS: i64 = 30_000;
/// A message carries at most this much of an edit's diff.
const MAX_DIFF_CHARS: usize = 20_000;
const MAX_COMMENT_CHARS: usize = 4_000;
/// A comment's message quotes at most this much of its line.
const MAX_QUOTE_CHARS: usize = 120;

/// What happened to the doc's source file on an edit.
pub(super) enum SourceFile {
    Written,
    /// It no longer held the edited version, or isn't a plain file.
    LeftAlone,
}

impl Core {
    /// The owner's `text` as the next version of doc `id`, edited from
    /// version `base`. 409 when `base` isn't the latest. Text equal to the
    /// latest changes nothing. Returns the artifact as it is after.
    pub fn edit_artifact(&self, id: &str, base: u32, text: &str) -> Result<ArtifactView> {
        let a = self.artifact(id)?;
        doc_only(&a)?;
        // Checked again as the version is written; this one answers 409
        // for a base old enough to be pruned.
        if base != a.latest {
            return Err(CoreError::Conflict(format!(
                "v{} is the latest now; edit that instead",
                a.latest
            )));
        }
        let (_, edited) = self.artifact_file(id, base)?;
        let before = std::fs::read(&edited)?;
        let source = self.artifact_source(id)?;
        let (_, n) = self.publish_version(
            &a.mate_id,
            &source,
            text.as_bytes(),
            None,
            Made::Edited(base),
        )?;
        if n == base {
            return self.artifact(id);
        }
        let file = write_source(&source, &before, text.as_bytes());
        let diff = self.artifact_changes(id, base, n)?;
        let mut msg = format!("I edited {} as v{n}, from v{base}. ", a.title);
        match file {
            SourceFile::Written => {
                let _ = write!(
                    msg,
                    "It's saved to `{}`, so your next change starts from mine.",
                    source.display()
                );
            }
            SourceFile::LeftAlone => {
                let _ = write!(
                    msg,
                    "I left `{}` alone because it no longer holds v{base}: apply my \
                     changes to it before you publish again.",
                    source.display()
                );
            }
        }
        msg.push_str("\n\n```diff\n");
        msg.push_str(cut(&diff, MAX_DIFF_CHARS).trim_end());
        msg.push_str("\n```");
        if diff.chars().count() > MAX_DIFF_CHARS {
            let (_, whole) = self.artifact_file(id, n)?;
            let _ = write!(msg, "\n\nThe whole of v{n} is at `{}`.", whole.display());
        }
        // Comments waiting for their batch ride along.
        let pending = self.pending_comments(id)?;
        if !pending.is_empty() {
            msg.push_str("\n\n");
            msg.push_str(&self.comments_text(&a, &source, &pending));
        }
        self.tell_mate(id, &msg, &pending);
        self.artifact(id)
    }

    /// Adds the owner's comment on a line of a doc version. The mate hears
    /// of it with any others made within [`COMMENT_BATCH_MS`].
    pub fn add_artifact_comment(&self, id: &str, req: &AddComment) -> Result<ArtifactComment> {
        let a = self.artifact(id)?;
        doc_only(&a)?;
        let body = req.body.trim();
        if body.is_empty() {
            return Err(CoreError::BadRequest("the comment is empty".into()));
        }
        if body.chars().count() > MAX_COMMENT_CHARS {
            return Err(CoreError::BadRequest(format!(
                "comments are limited to {MAX_COMMENT_CHARS} characters"
            )));
        }
        let (_, path) = self.artifact_file(id, req.version)?;
        let lines = std::fs::read_to_string(&path)?.lines().count().max(1) as u32;
        if req.line == 0 || req.line > lines {
            return Err(CoreError::BadRequest(format!(
                "v{} has lines 1 to {lines}",
                req.version
            )));
        }
        let comment = ArtifactComment {
            id: new_id("cm"),
            artifact_id: id.to_owned(),
            version: req.version,
            line: req.line,
            body: body.to_owned(),
            author: ArtifactAuthor::Owner,
            created_at: now_ms(),
            sent_at: None,
            resolved_by: None,
        };
        self.lock().db.execute(
            "INSERT INTO artifact_comments (id, artifact_id, n, line, body, author, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                comment.id,
                comment.artifact_id,
                comment.version,
                comment.line,
                comment.body,
                comment.author.as_str(),
                comment.created_at
            ],
        )?;
        self.emit(StreamEvent::ArtifactComment {
            comment: comment.clone(),
        });
        Ok(comment)
    }

    /// A doc's comments, oldest first.
    pub fn artifact_comments(&self, id: &str) -> Result<Vec<ArtifactComment>> {
        self.artifact(id)?;
        Ok(comments(&self.lock().db, "artifact_id = ?1", [id])?)
    }

    /// From the watchdog: each doc whose oldest unsent, open comment is
    /// [`COMMENT_BATCH_MS`] old sends its mate every such comment in one
    /// message. A doc whose mate isn't open keeps them until it is.
    pub(super) fn send_due_comments(&self, now: i64) {
        let due: Vec<String> = {
            let inner = self.lock();
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT c.artifact_id, a.mate_id FROM artifact_comments c
                 JOIN artifacts a ON a.id = c.artifact_id
                 WHERE c.msg_id IS NULL AND c.resolved_by IS NULL
                 GROUP BY c.artifact_id HAVING MIN(c.created_at) <= ?1",
            ) else {
                return;
            };
            stmt.query_map([now - COMMENT_BATCH_MS], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .map(|rows| {
                rows.filter_map(|r| r.ok())
                    .filter(|(_, mate)| open_live(&inner, mate).is_ok())
                    .map(|(id, _)| id)
                    .collect()
            })
            .unwrap_or_default()
        };
        for id in due {
            if let Err(e) = self.send_comments(&id) {
                tracing::warn!("could not send the comments on {id}: {e}");
            }
        }
    }

    fn send_comments(&self, id: &str) -> Result<()> {
        let a = self.artifact(id)?;
        let pending = self.pending_comments(id)?;
        if pending.is_empty() {
            return Ok(());
        }
        let source = self.artifact_source(id)?;
        let text = self.comments_text(&a, &source, &pending);
        self.tell_mate(id, &text, &pending);
        Ok(())
    }

    /// After the mate published version `n`: each open comment on an
    /// earlier version whose line changed between that version and `n` is
    /// resolved by `n`.
    pub(super) fn resolve_comments(&self, id: &str, n: u32) {
        let open = {
            let inner = self.lock();
            comments(
                &inner.db,
                "artifact_id = ?1 AND resolved_by IS NULL AND n < ?2",
                params![id, n],
            )
        };
        let Ok(open) = open else {
            return;
        };
        let mut changed: HashMap<u32, Option<Vec<(u32, u32)>>> = HashMap::new();
        for mut c in open {
            let ranges = changed
                .entry(c.version)
                .or_insert_with(|| self.changed_lines(id, c.version, n).ok());
            let Some(ranges) = ranges else {
                continue;
            };
            if !ranges
                .iter()
                .any(|&(from, to)| (from..to).contains(&c.line))
            {
                continue;
            }
            let resolved = self.lock().db.execute(
                "UPDATE artifact_comments SET resolved_by = ?2 WHERE id = ?1",
                params![c.id, n],
            );
            if resolved.is_ok() {
                c.resolved_by = Some(n);
                self.emit(StreamEvent::ArtifactComment { comment: c });
            }
        }
    }

    /// The lines of version `from` that version `to` changed or removed,
    /// as half-open ranges counted from 1.
    fn changed_lines(&self, id: &str, from: u32, to: u32) -> Result<Vec<(u32, u32)>> {
        let (_, old) = self.artifact_file(id, from)?;
        let (_, new) = self.artifact_file(id, to)?;
        let out = factory::git_in(
            old.parent().unwrap_or(Path::new("/")),
            &[
                "diff",
                "--no-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "-U0",
                "--",
                &old.to_string_lossy(),
                &new.to_string_lossy(),
            ],
        )?;
        if !matches!(out.status.code(), Some(0 | 1)) {
            return Err(CoreError::Internal(anyhow::anyhow!(
                "git diff failed: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            )));
        }
        Ok(old_hunks(&String::from_utf8_lossy(&out.stdout)))
    }

    /// The comments on doc `id` that wait for their batch, oldest first.
    fn pending_comments(&self, id: &str) -> Result<Vec<ArtifactComment>> {
        Ok(comments(
            &self.lock().db,
            "artifact_id = ?1 AND msg_id IS NULL AND resolved_by IS NULL",
            [id],
        )?)
    }

    /// The doc's source file, as the mate published it.
    fn artifact_source(&self, id: &str) -> Result<PathBuf> {
        let source: String = self
            .lock()
            .db
            .query_row(
                "SELECT source_path FROM artifacts WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| CoreError::NotFound("no such artifact".into()))?;
        Ok(PathBuf::from(source))
    }

    /// "Comments on Meal plan…", one line per comment, quoting the line.
    fn comments_text(&self, a: &ArtifactView, source: &Path, list: &[ArtifactComment]) -> String {
        let mut text = format!(
            "Comments on {} (`{}`). Change the doc for them and publish it again:\n",
            a.title,
            source.display()
        );
        let mut lines: HashMap<u32, Vec<String>> = HashMap::new();
        for c in list {
            let quoted = lines
                .entry(c.version)
                .or_insert_with(|| {
                    self.artifact_file(&a.id, c.version)
                        .and_then(|(_, p)| Ok(std::fs::read_to_string(p)?))
                        .map(|t| t.lines().map(str::to_owned).collect())
                        .unwrap_or_default()
                })
                .get(c.line as usize - 1)
                .map(|l| cut(l.trim(), MAX_QUOTE_CHARS))
                .unwrap_or_default();
            let _ = write!(text, "\n- v{}, line {}", c.version, c.line);
            if !quoted.is_empty() {
                let _ = write!(text, " (\"{quoted}\")");
            }
            let _ = write!(text, ": {}", c.body);
        }
        text
    }

    /// Sends the mate that made doc `id` `text` as an owner message about
    /// its latest version, and marks `sent` as told by it. The message goes
    /// to the doc's session: when the mate is in another one, it waits
    /// there and the mate goes back to it once idle. Nothing is sent when
    /// the mate isn't open; the comments then wait for it.
    fn tell_mate(&self, id: &str, text: &str, sent: &[ArtifactComment]) {
        let about = self
            .artifact(id)
            .and_then(|a| Ok((a, self.artifact_session(id)?)));
        let (a, session) = match about {
            Ok(about) => about,
            Err(e) => {
                tracing::warn!("not telling the mate about {id}: {e}");
                return;
            }
        };
        let mate = a.mate_id.as_str();
        let msg_id = {
            let mut inner = self.lock();
            if let Err(e) = open_live(&inner, mate) {
                tracing::info!("not telling {mate} about its doc: {e}");
                return;
            }
            Self::engage(&mut inner, mate);
            let about = About::Artifact(ArtifactRef {
                id: a.id.clone(),
                title: a.title.clone(),
                kind: a.kind,
                version: a.latest,
            });
            let into = session.map_or(IntoSession::Current, IntoSession::Session);
            let msg = self.deliver(
                &mut inner,
                mate,
                EventKind::Chat,
                text,
                &[],
                None,
                None,
                Some(about),
                into,
                None,
                now_ms(),
            );
            match msg {
                Ok(m) => m.id,
                Err(e) => {
                    tracing::warn!("could not tell {mate} about its doc: {e}");
                    return;
                }
            }
        };
        let now = now_ms();
        for c in sent {
            let marked = self.lock().db.execute(
                "UPDATE artifact_comments SET msg_id = ?2, sent_at = ?3 WHERE id = ?1",
                params![c.id, msg_id, now],
            );
            if marked.is_ok() {
                self.emit(StreamEvent::ArtifactComment {
                    comment: ArtifactComment {
                        sent_at: Some(now),
                        ..c.clone()
                    },
                });
            }
        }
        self.switch_due(Some(mate));
    }
}

/// Edits and comments are for docs only, for now.
fn doc_only(a: &ArtifactView) -> Result<()> {
    if a.kind == ArtifactKind::Doc {
        Ok(())
    } else {
        Err(CoreError::BadRequest(
            "only a doc can be edited or commented on".into(),
        ))
    }
}

/// Writes `text` over `source` when it's a plain file still holding
/// `before`.
pub(super) fn write_source(source: &Path, before: &[u8], text: &[u8]) -> SourceFile {
    let plain = std::fs::symlink_metadata(source).is_ok_and(|m| m.is_file());
    if plain
        && std::fs::read(source).is_ok_and(|b| b == before)
        && std::fs::write(source, text).is_ok()
    {
        SourceFile::Written
    } else {
        SourceFile::LeftAlone
    }
}

/// The old side of each hunk in a `-U0` unified diff, as half-open line
/// ranges: `@@ -12,2 +12 @@` changed lines 12 and 13; `@@ -12,0 …` only
/// added after line 12.
fn old_hunks(diff: &str) -> Vec<(u32, u32)> {
    diff.lines()
        .filter_map(|l| l.strip_prefix("@@ -"))
        .filter_map(|l| l.split_whitespace().next())
        .filter_map(|old| {
            let (start, len) = match old.split_once(',') {
                Some((s, l)) => (s.parse::<u32>().ok()?, l.parse::<u32>().ok()?),
                None => (old.parse::<u32>().ok()?, 1),
            };
            (len > 0).then_some((start, start + len))
        })
        .collect()
}

/// At most `max` characters of `s`.
fn cut(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &s[..at]),
        None => s.to_owned(),
    }
}

/// Comments matching `filter` (a `WHERE` condition), oldest first.
fn comments(
    db: &Connection,
    filter: &str,
    args: impl rusqlite::Params,
) -> rusqlite::Result<Vec<ArtifactComment>> {
    db.prepare(&format!(
        "SELECT id, artifact_id, n, line, body, author, created_at, sent_at, resolved_by
         FROM artifact_comments WHERE {filter} ORDER BY created_at, rowid"
    ))?
    .query_map(args, |r| {
        Ok(ArtifactComment {
            id: r.get(0)?,
            artifact_id: r.get(1)?,
            version: r.get(2)?,
            line: r.get(3)?,
            body: r.get(4)?,
            author: ArtifactAuthor::parse(&r.get::<_, String>(5)?),
            created_at: r.get(6)?,
            sent_at: r.get(7)?,
            resolved_by: r.get(8)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::ManualEngine;
    use ttyl_api::api::{CreateMate, EditArtifact, SendMessage, Targets};

    struct Fixture {
        core: Arc<Core>,
        dir: tempfile::TempDir,
        mate: String,
        rx: mpsc::UnboundedReceiver<DaemonFrame>,
        conn: u64,
    }

    /// A mate with a connected channel, and its meal plan's v1 published
    /// from a real file.
    fn fixture(plan: &str) -> (Fixture, String, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let core = Core::new(
            Config {
                data_dir: dir.path().join("data"),
                profiles_dir: dir.path().join("profiles"),
                memory_dir: dir.path().join("memory"),
                channel_command: vec!["bun".into(), "channel.ts".into()],
            },
            Arc::new(ManualEngine),
            crate::db::open_memory().unwrap(),
        )
        .unwrap();
        core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
        let mate = core.create(CreateMate::default()).unwrap().id;
        let secret = core.lock().live.get(&mate).unwrap().rec.secret.clone();
        let (tx, rx) = mpsc::unbounded_channel();
        let conn = core.channel_hello(&mate, &secret, tx).unwrap();
        let source = dir.path().join("meal-plan.md");
        std::fs::write(&source, plan).unwrap();
        let (id, _) = core
            .publish_artifact(&mate, &source, plan.as_bytes(), None)
            .unwrap();
        let mut f = Fixture {
            core,
            dir,
            mate,
            rx,
            conn,
        };
        f.told();
        (f, id, source)
    }

    impl Fixture {
        /// What the mate was sent since the last call.
        fn told(&mut self) -> Vec<String> {
            let mut out = Vec::new();
            while let Ok(f) = self.rx.try_recv() {
                if let DaemonFrame::Event { content, .. } = f {
                    out.push(content);
                }
            }
            out
        }

        /// The mate's worker connects again, as it does after a restart.
        fn connect(&mut self) {
            let secret = self.core.lock().live[&self.mate].rec.secret.clone();
            let (tx, rx) = mpsc::unbounded_channel();
            self.conn = self.core.channel_hello(&self.mate, &secret, tx).unwrap();
            self.rx = rx;
        }

        /// The owner clears the mate: it answers its wrap-up, when it gets
        /// one, and starts a new session, connected.
        fn clear(&mut self) -> Option<String> {
            self.core.switch_session(&self.mate, None).unwrap();
            if self.core.lock().live[&self.mate].wrap_up.is_some() {
                self.core.channel_frame(
                    &self.mate,
                    self.conn,
                    ChannelFrame::Reply {
                        req: 1,
                        text: "Wrapped up.".into(),
                        msg_id: None,
                        options: vec![],
                        speak: None,
                    },
                );
            }
            self.connect();
            self.session()
        }

        fn session(&self) -> Option<String> {
            self.core.get(&self.mate).unwrap().session
        }

        /// The owner message that starts with `start`.
        fn sent(&self, start: &str) -> MessageView {
            self.core
                .messages(&self.mate, None, 100)
                .unwrap()
                .into_iter()
                .find(|m| m.role == Role::User && m.text.starts_with(start))
                .unwrap()
        }

        fn publish(&self, source: &Path, text: &str) -> u32 {
            std::fs::write(source, text).unwrap();
            self.core
                .publish_artifact(&self.mate, source, text.as_bytes(), None)
                .unwrap()
                .1
        }

        fn comment(&self, id: &str, version: u32, line: u32, body: &str) -> ArtifactComment {
            self.core
                .add_artifact_comment(
                    id,
                    &AddComment {
                        version,
                        line,
                        body: body.into(),
                    },
                )
                .unwrap()
        }
    }

    const PLAN: &str =
        "# Meal plan\nMonday: soup\nTuesday: pasta\nWednesday: rice\nThursday: tacos\n";

    #[tokio::test]
    async fn an_edit_on_the_latest_is_the_owners_next_version_and_wakes_the_mate() {
        let (mut f, id, source) = fixture(PLAN);
        let edited = PLAN.replace("Tuesday: pasta", "Tuesday: salad");
        let view = f.core.edit_artifact(&id, 1, &edited).unwrap();

        assert_eq!(view.latest, 2);
        let authors: Vec<_> = view.versions.iter().map(|v| (v.n, v.author)).collect();
        assert_eq!(
            authors,
            [(1, ArtifactAuthor::Mate), (2, ArtifactAuthor::Owner)]
        );
        let (_, v2) = f.core.artifact_file(&id, 2).unwrap();
        assert_eq!(std::fs::read_to_string(v2).unwrap(), edited);
        assert_eq!(std::fs::read_to_string(&source).unwrap(), edited);

        let told = f.told();
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(told[0].starts_with("I edited Meal plan as v2, from v1. It's saved to"));
        assert!(told[0].contains("-Tuesday: pasta\n+Tuesday: salad"));
        let log = f.core.messages(&f.mate, None, 10).unwrap();
        assert_eq!(log.last().unwrap().role, Role::User);
        assert_eq!(log.last().unwrap().text, told[0]);

        // The same text again changes nothing and says nothing.
        assert_eq!(f.core.edit_artifact(&id, 2, &edited).unwrap().latest, 2);
        assert!(f.told().is_empty());
    }

    #[tokio::test]
    async fn an_edit_on_a_stale_base_is_refused() {
        let (mut f, id, source) = fixture(PLAN);
        let v2 = PLAN.replace("soup", "stew");
        assert_eq!(f.publish(&source, &v2), 2);
        f.told();

        let stale = f.core.edit_artifact(&id, 1, "# Mine");
        assert!(matches!(stale, Err(CoreError::Conflict(_))), "{stale:?}");
        assert_eq!(f.core.artifact(&id).unwrap().latest, 2);
        assert_eq!(std::fs::read_to_string(&source).unwrap(), v2);
        assert!(f.told().is_empty());
    }

    #[tokio::test]
    async fn a_source_the_mate_changed_since_is_left_alone() {
        let (mut f, id, source) = fixture(PLAN);
        std::fs::write(&source, "# Unpublished work").unwrap();
        let edited = PLAN.replace("pasta", "salad");
        assert_eq!(f.core.edit_artifact(&id, 1, &edited).unwrap().latest, 2);
        assert_eq!(
            std::fs::read_to_string(&source).unwrap(),
            "# Unpublished work"
        );
        let told = f.told();
        assert!(told[0].contains("I left"), "{told:?}");
        assert!(told[0].contains("no longer holds v1"));
    }

    #[tokio::test]
    async fn comments_within_the_window_go_out_as_one_message() {
        let (mut f, id, _) = fixture(PLAN);
        let first = f.comment(&id, 1, 5, "make it vegetarian");
        f.comment(&id, 1, 2, "too much soup");
        assert_eq!(first.sent_at, None);

        f.core
            .send_due_comments(first.created_at + COMMENT_BATCH_MS - 1);
        assert!(f.told().is_empty());
        f.core
            .send_due_comments(first.created_at + COMMENT_BATCH_MS);
        let told = f.told();
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(
            told[0],
            format!(
                "Comments on Meal plan (`{}`). Change the doc for them and publish it \
                 again:\n\n\
                 - v1, line 5 (\"Thursday: tacos\"): make it vegetarian\n\
                 - v1, line 2 (\"Monday: soup\"): too much soup",
                f.dir.path().join("meal-plan.md").display()
            )
        );
        assert!(f
            .core
            .artifact_comments(&id)
            .unwrap()
            .iter()
            .all(|c| c.sent_at.is_some()));

        // Sent ones aren't sent again; a later one starts its own batch.
        f.core.send_due_comments(now_ms() + COMMENT_BATCH_MS);
        assert!(f.told().is_empty());
        let later = f.comment(&id, 1, 3, "pasta twice?");
        f.core
            .send_due_comments(later.created_at + COMMENT_BATCH_MS);
        let told = f.told();
        assert_eq!(told.len(), 1);
        assert!(told[0].ends_with("- v1, line 3 (\"Tuesday: pasta\"): pasta twice?"));
    }

    #[tokio::test]
    async fn an_edit_carries_comments_waiting_for_their_batch() {
        let (mut f, id, _) = fixture(PLAN);
        f.comment(&id, 1, 5, "make it vegetarian");
        f.core
            .edit_artifact(&id, 1, &PLAN.replace("pasta", "salad"))
            .unwrap();
        let told = f.told();
        assert_eq!(told.len(), 1);
        assert!(told[0].contains("+Tuesday: salad"));
        assert!(told[0].contains("- v1, line 5 (\"Thursday: tacos\"): make it vegetarian"));
        f.core.send_due_comments(now_ms() + COMMENT_BATCH_MS);
        assert!(f.told().is_empty());
    }

    #[tokio::test]
    async fn the_mate_resolves_a_comment_by_changing_its_line() {
        let (f, id, source) = fixture(PLAN);
        let thursday = f.comment(&id, 1, 5, "make it vegetarian");
        let monday = f.comment(&id, 1, 2, "too much soup");
        let resolved = |c: &ArtifactComment| {
            f.core
                .artifact_comments(&id)
                .unwrap()
                .into_iter()
                .find(|x| x.id == c.id)
                .unwrap()
                .resolved_by
        };

        // A line added above Thursday changes neither line.
        let v2 = PLAN.replace("Thursday", "Wednesday dessert: fruit\nThursday");
        assert_eq!(f.publish(&source, &v2), 2);
        assert_eq!(resolved(&thursday), None);

        let v3 = v2.replace("Thursday: tacos", "Thursday: bean tacos");
        assert_eq!(f.publish(&source, &v3), 3);
        assert_eq!(resolved(&thursday), Some(3));
        assert_eq!(resolved(&monday), None);

        // The owner's own edit of a line doesn't resolve it.
        f.core
            .edit_artifact(&id, 3, &v3.replace("soup", "stew"))
            .unwrap();
        assert_eq!(resolved(&monday), None);
    }

    #[tokio::test]
    async fn only_docs_take_edits_and_comments_on_lines_they_have() {
        let (f, id, _) = fixture(PLAN);
        let bad = |r: Result<ArtifactComment>| matches!(r, Err(CoreError::BadRequest(_)));
        let at = |version, line, body: &str| {
            f.core.add_artifact_comment(
                &id,
                &AddComment {
                    version,
                    line,
                    body: body.into(),
                },
            )
        };
        assert!(bad(at(1, 0, "x")));
        assert!(bad(at(1, 6, "x")));
        assert!(bad(at(1, 5, "  ")));
        assert!(matches!(at(9, 1, "x"), Err(CoreError::NotFound(_))));

        let code = f.dir.path().join("plan.py");
        std::fs::write(&code, "print(1)\n").unwrap();
        let (code_id, _) = f
            .core
            .publish_artifact(&f.mate, &code, b"print(1)\n", None)
            .unwrap();
        let edit: EditArtifact = serde_json::from_str(r#"{"base":1,"text":"print(2)"}"#).unwrap();
        assert!(matches!(
            f.core.edit_artifact(&code_id, edit.base, &edit.text),
            Err(CoreError::BadRequest(_))
        ));
        assert!(matches!(
            f.core.add_artifact_comment(
                &code_id,
                &AddComment {
                    version: 1,
                    line: 1,
                    body: "x".into()
                }
            ),
            Err(CoreError::BadRequest(_))
        ));
    }

    #[tokio::test]
    async fn a_comment_and_an_edit_reach_the_session_that_made_the_doc() {
        let (mut f, id, _) = fixture(PLAN);
        let made_in = f.session();
        let cleared = f.clear();
        assert_ne!(cleared, made_in);

        let c = f.comment(&id, 1, 5, "make it vegetarian");
        f.core.send_due_comments(c.created_at + COMMENT_BATCH_MS);
        // Not into the session the mate was in: it goes back to the doc's.
        assert!(f.told().is_empty());
        let comment = f.sent("Comments on Meal plan");
        assert_eq!(comment.session, made_in);
        let about = comment
            .artifact
            .as_ref()
            .map(|a| (a.id.as_str(), a.version));
        assert_eq!(about, Some((id.as_str(), 1)));
        assert_eq!(f.session(), made_in);
        f.connect();
        assert!(f.told().contains(&comment.text));

        f.clear();
        f.core
            .edit_artifact(&id, 1, &PLAN.replace("pasta", "salad"))
            .unwrap();
        assert!(f.told().is_empty());
        let edit = f.sent("I edited Meal plan as v2");
        assert_eq!(edit.session, made_in);
        assert_eq!(edit.artifact.map(|a| a.version), Some(2));
        // The owner's version leaves the doc where it was.
        assert_eq!(f.core.artifact_session(&id).unwrap(), made_in);
        assert_eq!(f.session(), made_in);
        f.connect();
        assert!(f.told().contains(&edit.text));
    }

    #[tokio::test]
    async fn a_clear_while_a_comment_waits_leaves_it_in_the_docs_session() {
        let (mut f, id, _) = fixture(PLAN);
        let made_in = f.session();
        let cleared = f.clear();
        // Mid-turn on something else, so the mate stays where it is.
        f.core
            .send(SendMessage {
                targets: Targets {
                    ids: vec![f.mate.clone()],
                    ..Default::default()
                },
                text: "check the build".into(),
                new_name: None,
                new_workspace: None,
                new_model: None,
                attachments: Vec::new(),
                steer: false,
                at_reset: false,
                via: None,
                route: None,
                backlog: None,
                idempotency_key: None,
                tone: None,
            })
            .unwrap();
        f.told();

        let c = f.comment(&id, 1, 2, "too much soup");
        f.core.send_due_comments(c.created_at + COMMENT_BATCH_MS);
        assert!(f.told().is_empty());
        assert_eq!(f.session(), cleared);
        assert_eq!(f.sent("Comments on Meal plan").session, made_in);

        // Past the turn's start, so the clear ends it.
        std::thread::sleep(std::time::Duration::from_millis(5));
        f.clear();
        assert!(f.told().is_empty());
        let comment = f.sent("Comments on Meal plan");
        assert_eq!(comment.session, made_in);

        f.core.switch_due(Some(&f.mate));
        assert_eq!(f.session(), made_in);
        f.connect();
        assert!(f.told().contains(&comment.text));
    }

    #[test]
    fn hunks_name_the_old_lines_changed() {
        let diff =
            "--- a\n+++ b\n@@ -3 +3 @@\n-x\n+y\n@@ -7,2 +7,0 @@\n-a\n-b\n@@ -9,0 +8 @@\n+c\n";
        assert_eq!(old_hunks(diff), vec![(3, 4), (7, 9)]);
    }
}
