//! Changes this turn (#840): what a turn did to the mate's worktrees.
//!
//! When a turn starts and when it ends, each git folder of the mate's own
//! folder is snapshotted as a tree object: `read-tree HEAD` and `add -A`
//! into a throwaway index file (never the repository's own index, so no
//! stash and no change a mate or the owner would see), then `write-tree`.
//! The diff of the two trees is the turn's change, untracked files
//! included, ignored ones not. The trees stay in ttyld's memory for the
//! turns it keeps; git's own gc collects the objects later.
//!
//! The work runs on its own thread, never under the core's lock. Capped:
//! files, and bytes of each patch, so a big refactor can't flood a client.
//! Reverting a file puts the start's version back, and only while the file
//! still is what the turn left (a later edit is not undone behind its back).

use super::*;
use std::process::{Command, Stdio};
use ttyl_api::api::{ChangeStatus, FileChange, TurnChanges};

/// Files whose patch is sent; the rest only count in `more`.
const MAX_FILES: usize = 40;
/// Bytes of one file's patch.
const MAX_PATCH: usize = 24 * 1024;
/// Bytes of patches over all files.
const MAX_PATCHES: usize = 256 * 1024;
/// Turns whose snapshots are kept per mate.
const KEPT_TURNS: usize = 8;

/// Where one turn began and ended: a tree per git folder.
#[derive(Clone, Default)]
pub(super) struct Snaps {
    captain: bool,
    pub(super) start: Vec<(PathBuf, String)>,
    pub(super) end: Option<Vec<(PathBuf, String)>>,
}

type Job = Box<dyn FnOnce() + Send>;

/// Each mate's turns (oldest first) and their snapshots, and the snapshot
/// jobs waiting per mate: one runs at a time, in the order they were queued,
/// so a turn's end always sees its start.
#[derive(Default)]
pub(super) struct Store {
    turns: HashMap<String, Vec<(String, Snaps)>>,
    queues: HashMap<String, std::collections::VecDeque<Job>>,
    running: std::collections::HashSet<String>,
}

pub(super) type Shared = Arc<Mutex<Store>>;

/// Runs `job` after the jobs already queued for `mate`.
fn enqueue(store: &Shared, mate: &str, job: Job) {
    let spawn = {
        let mut s = store.lock().unwrap_or_else(|e| e.into_inner());
        s.queues.entry(mate.to_owned()).or_default().push_back(job);
        s.running.insert(mate.to_owned())
    };
    if !spawn {
        return;
    }
    let (store, mate) = (store.clone(), mate.to_owned());
    std::thread::spawn(move || loop {
        let job = {
            let mut s = store.lock().unwrap_or_else(|e| e.into_inner());
            match s.queues.get_mut(&mate).and_then(|q| q.pop_front()) {
                Some(j) => j,
                None => {
                    s.queues.remove(&mate);
                    s.running.remove(&mate);
                    return;
                }
            }
        };
        // A panicking job must not leave the mate's queue marked running.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
    });
}

/// The git folders of a mate's own folder: itself, and its worktrees.
fn roots_of(workspace: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    if workspace.join(".git").exists() {
        out.push(workspace.to_owned());
    }
    if let Ok(rd) = std::fs::read_dir(workspace) {
        let mut subs: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.join(".git").exists())
            .collect();
        subs.sort();
        out.extend(subs);
    }
    out
}

fn git(root: &Path, index: Option<&Path>, args: &[&str]) -> Option<String> {
    let mut c = Command::new("git");
    c.arg("-C")
        .arg(root)
        .args(["-c", "core.quotepath=off"])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        // A path is a path: no globs or `:(magic)`.
        .env("GIT_LITERAL_PATHSPECS", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if let Some(i) = index {
        c.env("GIT_INDEX_FILE", i);
    }
    let out = c.output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Copies the index `real` to `to` with its modification time. Git compares
/// that time with a file's to tell an edit made in the same tick, one that
/// leaves size and time as recorded; a copy dated now hides such an edit.
fn copy_index(real: &Path, to: &Path) -> std::io::Result<()> {
    let mut from = std::fs::File::open(real)?;
    let at = from.metadata()?.modified()?;
    let mut out = std::fs::File::create(to)?;
    std::io::copy(&mut from, &mut out)?;
    out.set_modified(at)
}

/// The tree of `root`'s working files now: tracked and untracked, ignored
/// ones left out. `None` when git can't say.
fn tree_of(root: &Path) -> Option<String> {
    let index = std::env::temp_dir().join(format!(
        "ttyl-snap-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default()
    ));
    // Seeded from the real index, whose stat cache saves hashing every file
    // again; a repository with no index yet starts from HEAD, or from nothing.
    let seeded = git(root, None, &["rev-parse", "--git-path", "index"])
        .map(|p| root.join(p.trim()))
        .is_some_and(|real| copy_index(&real, &index).is_ok());
    if !seeded {
        let _ = git(root, Some(&index), &["read-tree", "HEAD"]);
    }
    let tree = git(root, Some(&index), &["add", "-A"])
        .and_then(|_| git(root, Some(&index), &["write-tree"]))
        .map(|t| t.trim().to_owned());
    let _ = std::fs::remove_file(&index);
    tree.filter(|t| !t.is_empty())
}

fn snapshot(roots: &[PathBuf]) -> Vec<(PathBuf, String)> {
    roots
        .iter()
        .filter_map(|r| Some((r.clone(), tree_of(r)?)))
        .collect()
}

/// A folder's name inside the mate's folder, or `.` for the folder itself.
pub(super) fn root_name(workspace: &Path, root: &Path) -> String {
    root.strip_prefix(workspace)
        .ok()
        .and_then(|p| p.to_str())
        .filter(|p| !p.is_empty())
        .unwrap_or(".")
        .to_owned()
}

/// The files that differ between two trees, with their patches capped.
fn diff(
    workspace: &Path,
    root: &Path,
    a: &str,
    b: &str,
    budget: &mut usize,
) -> (Vec<FileChange>, u32) {
    if a == b {
        return (vec![], 0);
    }
    let list = |mode: &str| {
        git(
            root,
            None,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-renames",
                "-z",
                mode,
                a,
                b,
            ],
        )
        .unwrap_or_default()
    };
    let status = list("--name-status");
    let stat = list("--numstat");
    // `--numstat -z`: `adds\tdels\tpath\0`; `--name-status -z`: `M\0path\0`.
    let mut counts: HashMap<&str, (Option<u32>, Option<u32>)> = HashMap::new();
    for rec in stat.split('\0').filter(|r| !r.is_empty()) {
        let mut it = rec.splitn(3, '\t');
        if let (Some(add), Some(del), Some(path)) = (it.next(), it.next(), it.next()) {
            counts.insert(path, (add.parse().ok(), del.parse().ok()));
        }
    }
    let mut fields = status.split('\0').filter(|r| !r.is_empty());
    let mut files = Vec::new();
    let mut more = 0u32;
    while let (Some(code), Some(path)) = (fields.next(), fields.next()) {
        let status = match code.chars().next() {
            Some('A') => ChangeStatus::Added,
            Some('D') => ChangeStatus::Deleted,
            _ => ChangeStatus::Modified,
        };
        let (add, del) = counts.get(path).copied().unwrap_or((None, None));
        let binary = add.is_none();
        let mut f = FileChange {
            root: root_name(workspace, root),
            path: path.to_owned(),
            status,
            additions: add.unwrap_or(0),
            deletions: del.unwrap_or(0),
            binary,
            patch: String::new(),
            cut: false,
        };
        if files.len() >= MAX_FILES {
            more += 1;
            continue;
        }
        if !binary && *budget > 0 {
            let patch = git(
                root,
                None,
                &[
                    "diff",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-renames",
                    a,
                    b,
                    "--",
                    path,
                ],
            )
            .unwrap_or_default();
            // Without the header lines, which the card has no use for.
            let body = patch.find("\n@@").map_or("", |i| &patch[i + 1..]);
            let room = MAX_PATCH.min(*budget);
            let mut end = body.len().min(room);
            while !body.is_char_boundary(end) {
                end -= 1;
            }
            f.cut = end < body.len();
            f.patch = body[..end].to_owned();
            *budget -= end;
        } else if !binary {
            f.cut = true;
        }
        files.push(f);
    }
    (files, more)
}

/// Totals only, for the event that says a turn changed something.
fn totals(pairs: &[(PathBuf, String, String)]) -> (u32, u32, u32) {
    let (mut n, mut add, mut del) = (0, 0, 0);
    for (root, a, b) in pairs {
        if a == b {
            continue;
        }
        let stat = git(
            root,
            None,
            &[
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-renames",
                "--numstat",
                a,
                b,
            ],
        )
        .unwrap_or_default();
        for line in stat.lines() {
            let mut it = line.split('\t');
            n += 1;
            add += it.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
            del += it.next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
        }
    }
    (n, add, del)
}

fn pairs(start: &[(PathBuf, String)], end: &[(PathBuf, String)]) -> Vec<(PathBuf, String, String)> {
    start
        .iter()
        .filter_map(|(r, a)| {
            let b = &end.iter().find(|(e, _)| e == r)?.1;
            Some((r.clone(), a.clone(), b.clone()))
        })
        .collect()
}

fn changes_between(
    workspace: &Path,
    turn: &str,
    start: &[(PathBuf, String)],
    end: &[(PathBuf, String)],
) -> TurnChanges {
    let mut out = TurnChanges {
        turn: turn.to_owned(),
        ..TurnChanges::default()
    };
    let mut budget = MAX_PATCHES;
    for (root, a, b) in pairs(start, end) {
        let (files, more) = diff(workspace, &root, &a, &b, &mut budget);
        out.more += more;
        out.files.extend(files);
    }
    for f in &out.files {
        out.additions += f.additions;
        out.deletions += f.deletions;
    }
    out
}

impl Core {
    pub(super) fn workspace_of_live(&self, l: &Live) -> PathBuf {
        self.cfg
            .profiles_dir
            .join(&l.rec.profile)
            .join("workspaces")
            .join(&l.rec.id)
    }

    fn workspace_of_mate(&self, inner: &Inner, mate_id: &str) -> Option<PathBuf> {
        Some(self.workspace_of_live(inner.live.get(mate_id)?))
    }

    /// Capture the baseline before giving the prompt to the worker. Wait
    /// behind the previous end snapshot so its diff cannot include new work.
    pub(super) fn captain_baseline(
        &self,
        mate: &str,
        roots: Vec<PathBuf>,
    ) -> Result<Vec<(PathBuf, String)>> {
        let (send, receive) = std::sync::mpsc::channel();
        let count = roots.len();
        enqueue(
            &self.turn_changes,
            mate,
            Box::new(move || {
                let _ = send.send(snapshot(&roots));
            }),
        );
        let trees = receive.recv().map_err(|e| CoreError::Internal(e.into()))?;
        if trees.len() != count {
            return Err(CoreError::Conflict(
                "could not capture the Captain’s worktree before coding".into(),
            ));
        }
        Ok(trees)
    }

    pub(super) fn seed_captain_snapshot(
        &self,
        mate: &str,
        turn: &str,
        start: Vec<(PathBuf, String)>,
    ) {
        let mut store = self.turn_changes.lock().unwrap_or_else(|e| e.into_inner());
        let list = store.turns.entry(mate.to_owned()).or_default();
        list.push((
            turn.to_owned(),
            Snaps {
                captain: true,
                start,
                end: None,
            },
        ));
        let over = list.len().saturating_sub(KEPT_TURNS);
        list.drain(..over);
    }

    /// A canceled prompt never left ttyld, so its worktree is still at
    /// the baseline. A later turn's edits must not appear in its Changes.
    pub(super) fn end_undelivered_captain_snapshot(&self, mate: &str, turn: &str) {
        let mut store = self.turn_changes.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, snaps)) = store
            .turns
            .get_mut(mate)
            .and_then(|list| list.iter_mut().find(|(id, _)| id == turn))
        {
            snaps.end = Some(snaps.start.clone());
        }
    }

    fn captain_changes_dir(&self, mate: &str) -> PathBuf {
        self.cfg
            .data_dir
            .join("mates")
            .join(mate)
            .join("coding-changes")
    }

    pub(super) fn saved_captain_changes(&self, mate: &str, turn: &str) -> Option<TurnChanges> {
        let path = self.captain_changes_dir(mate).join(turn);
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }

    /// A turn began: snapshot the mate's folders as they are. Takes the
    /// lock-held state's facts and leaves at once; git runs on a thread.
    pub(super) fn snapshot_turn_start(&self, l: &Live, mate_id: &str, turn: &str) {
        let workspace = self.workspace_of_live(l);
        let store = self.turn_changes.clone();
        let (mate, turn) = (mate_id.to_owned(), turn.to_owned());
        {
            let mut s = store.lock().unwrap_or_else(|e| e.into_inner());
            let list = s.turns.entry(mate.clone()).or_default();
            if list.iter().any(|(id, snaps)| *id == turn && snaps.captain) {
                return;
            }
            list.push((turn.clone(), Snaps::default()));
            let over = list.len().saturating_sub(KEPT_TURNS);
            list.drain(..over);
        }
        let queue = store.clone();
        let who = mate.clone();
        enqueue(
            &queue,
            &who,
            Box::new(move || {
                let start = snapshot(&roots_of(&workspace));
                let mut s = store.lock().unwrap_or_else(|e| e.into_inner());
                if let Some((_, snaps)) = s
                    .turns
                    .get_mut(&mate)
                    .and_then(|l| l.iter_mut().find(|(t, _)| *t == turn))
                {
                    snaps.start = start;
                }
            }),
        );
    }

    /// A turn ended: snapshot again, then say how much it changed.
    pub(super) fn snapshot_turn_end(&self, l: &Live, mate_id: &str, turn: &str) {
        let workspace = self.workspace_of_live(l);
        let store = self.turn_changes.clone();
        let events = self.events.clone();
        let (mate, turn) = (mate_id.to_owned(), turn.to_owned());
        let saved = self
            .snaps_of(&mate, &turn)
            .filter(|s| s.captain)
            .map(|snaps| (self.captain_changes_dir(&mate), snaps.start));
        let queue = store.clone();
        let who = mate.clone();
        enqueue(
            &queue,
            &who,
            Box::new(move || {
                let roots = saved
                    .as_ref()
                    .map(|(_, start)| start.iter().map(|(root, _)| root.clone()).collect())
                    .unwrap_or_else(|| roots_of(&workspace));
                let end = snapshot(&roots);
                let start = {
                    let mut s = store.lock().unwrap_or_else(|e| e.into_inner());
                    let Some((_, snaps)) = s
                        .turns
                        .get_mut(&mate)
                        .and_then(|l| l.iter_mut().find(|(t, _)| *t == turn))
                    else {
                        return;
                    };
                    snaps.end = Some(end.clone());
                    snaps.start.clone()
                };
                if let Some((dir, _)) = saved {
                    let mut changes = changes_between(&workspace, &turn, &start, &end);
                    changes.unknown = roots.len() != end.len();
                    if let Ok(json) = serde_json::to_string(&changes) {
                        if let Err(e) = write_private(&dir.join(&turn), &json) {
                            tracing::warn!("could not save Captain turn changes: {e}");
                        }
                    }
                }
                let (files, additions, deletions) = totals(&pairs(&start, &end));
                if files > 0 {
                    let _ = events.send(StreamEvent::TurnChanges {
                        mate_id: mate,
                        turn,
                        files,
                        additions,
                        deletions,
                    });
                }
            }),
        );
    }

    pub(super) fn snaps_of(&self, mate_id: &str, turn: &str) -> Option<Snaps> {
        let s = self.turn_changes.lock().unwrap_or_else(|e| e.into_inner());
        s.turns
            .get(mate_id)?
            .iter()
            .find(|(t, _)| t == turn)
            .map(|(_, s)| s.clone())
    }

    /// What `turn` changed: its start's snapshot against its end's, or
    /// against the folders now while it runs. Blocking: git runs here.
    pub fn turn_changes(&self, mate_id: &str, turn: &str) -> Result<TurnChanges> {
        let workspace = {
            let inner = self.lock();
            self.workspace_of_mate(&inner, mate_id)
                .ok_or_else(|| CoreError::NotFound(format!("no open mate {mate_id}")))?
        };
        let mut out = TurnChanges {
            turn: turn.to_owned(),
            ..TurnChanges::default()
        };
        let Some(snaps) = self.snaps_of(mate_id, turn).filter(|s| !s.start.is_empty()) else {
            out.unknown = true;
            return Ok(out);
        };
        let end = match snaps.end {
            Some(e) => e,
            None => {
                out.running = true;
                snapshot(&roots_of(&workspace))
            }
        };
        let mut changes = changes_between(&workspace, turn, &snaps.start, &end);
        changes.running = out.running;
        Ok(changes)
    }

    /// Puts one file back as it was when `turn` began: its start's content,
    /// or gone if the turn made it. Refuses when the file is no longer what
    /// the turn left, so a later edit isn't undone behind anyone's back.
    pub fn revert_change(&self, mate_id: &str, turn: &str, root: &str, path: &str) -> Result<()> {
        let bad = |m: &str| CoreError::BadRequest(m.to_owned());
        let rel = Path::new(path);
        if path.is_empty()
            || rel.is_absolute()
            || rel.components().any(|c| match c {
                std::path::Component::Normal(n) => n.eq_ignore_ascii_case(".git"),
                _ => true,
            })
        {
            return Err(bad("a path inside the folder"));
        }
        let workspace = {
            let inner = self.lock();
            self.workspace_of_mate(&inner, mate_id)
                .ok_or_else(|| CoreError::NotFound(format!("no open mate {mate_id}")))?
        };
        let snaps = self
            .snaps_of(mate_id, turn)
            .ok_or_else(|| CoreError::NotFound("no changes kept for that turn".into()))?;
        let dir = if root == "." {
            workspace.clone()
        } else {
            workspace.join(root)
        };
        let known = roots_of(&workspace);
        let dir = known
            .into_iter()
            .find(|r| *r == dir)
            .ok_or_else(|| bad("not one of the mate's folders"))?;
        let start = snaps
            .start
            .iter()
            .find(|(r, _)| *r == dir)
            .map(|(_, t)| t.clone())
            .ok_or_else(|| CoreError::NotFound("no snapshot of that folder".into()))?;
        let end = snaps
            .end
            .as_ref()
            .and_then(|e| e.iter().find(|(r, _)| *r == dir).map(|(_, t)| t.clone()));
        let file = dir.join(rel);
        // A link, or a path through one, could point out of the folder.
        if let Ok(real) = file.parent().unwrap_or(&dir).canonicalize() {
            if !real.starts_with(dir.canonicalize()?) {
                return Err(bad("a path inside the folder"));
            }
        }
        if file.is_symlink() {
            return Err(bad("not a link"));
        }
        // Only a file the turn changed: a blob in the start or the end tree
        // (not a folder, not something neither has), and different between them.
        let Some(end) = end else {
            return Err(CoreError::Conflict(
                "the turn is still running; revert when it ends".into(),
            ));
        };
        let blob = |tree: &str| {
            let spec = format!("{tree}:{path}");
            git(&dir, None, &["cat-file", "-t", &spec])
                .filter(|t| t.trim() == "blob")
                .and_then(|_| git(&dir, None, &["rev-parse", "--verify", "-q", &spec]))
                .map(|s| s.trim().to_owned())
        };
        let (was, left) = (blob(&start), blob(&end));
        if (was.is_none() && left.is_none()) || was == left {
            return Err(bad("not a file this turn changed"));
        }
        // Still what the turn left?
        let now = file
            .is_file()
            .then(|| git(&dir, None, &["hash-object", "--", path]).map(|s| s.trim().to_owned()))
            .flatten();
        if left != now {
            return Err(CoreError::Conflict(
                "the file changed since the turn ended".into(),
            ));
        }
        let existed = was.is_some();
        if existed {
            git(
                &dir,
                None,
                &[
                    "restore",
                    &format!("--source={start}"),
                    "--worktree",
                    "--",
                    path,
                ],
            )
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("git could not restore {path}")))?;
        } else if file.is_file() {
            std::fs::remove_file(&file)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .stdout(Stdio::null())
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    fn repo() -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        run(d.path(), &["init", "-q"]);
        std::fs::write(d.path().join("a.txt"), "one\ntwo\n").unwrap();
        std::fs::write(d.path().join(".gitignore"), "skip/\n").unwrap();
        run(d.path(), &["add", "-A"]);
        run(d.path(), &["commit", "-q", "-m", "init"]);
        d
    }

    #[test]
    fn a_snapshot_sees_a_same_size_edit_made_as_the_index_was_written() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("a.txt");
        let tick = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        let date = |p: &Path| {
            let f = std::fs::File::options().write(true).open(p).unwrap();
            f.set_modified(tick).unwrap();
        };
        run(d.path(), &["init", "-q"]);
        // The edit's change time would give it away; one tick has one of those too.
        run(d.path(), &["config", "core.trustctime", "false"]);
        std::fs::write(&file, "one\n").unwrap();
        date(&file);
        run(d.path(), &["add", "-A"]);
        date(&d.path().join(".git/index"));
        let before = tree_of(d.path()).unwrap();
        std::fs::write(&file, "two\n").unwrap();
        date(&file);
        assert_ne!(before, tree_of(d.path()).unwrap());
    }

    #[test]
    fn a_snapshot_leaves_the_real_index_alone_and_sees_untracked_files() {
        let d = repo();
        let before = tree_of(d.path()).unwrap();
        std::fs::write(d.path().join("new.txt"), "hi\n").unwrap();
        std::fs::create_dir(d.path().join("skip")).unwrap();
        std::fs::write(d.path().join("skip/x"), "ignored").unwrap();
        let after = tree_of(d.path()).unwrap();
        assert_ne!(before, after);
        let mut budget = MAX_PATCHES;
        let (files, more) = diff(d.path(), d.path(), &before, &after, &mut budget);
        assert_eq!(more, 0);
        assert_eq!(files.len(), 1, "the ignored file isn't counted");
        assert_eq!(files[0].path, "new.txt");
        assert_eq!(files[0].status, ChangeStatus::Added);
        assert_eq!((files[0].additions, files[0].deletions), (1, 0));
        assert!(files[0].patch.starts_with("@@"), "{}", files[0].patch);
        // The repository's own index never saw new.txt.
        let staged = git(d.path(), None, &["diff", "--cached", "--name-only"]).unwrap();
        assert!(staged.trim().is_empty());
    }

    #[test]
    fn edits_and_deletions_are_told_apart_and_a_big_patch_is_cut() {
        let d = repo();
        let a = tree_of(d.path()).unwrap();
        std::fs::write(d.path().join("a.txt"), "one\n".repeat(20_000)).unwrap();
        let b = tree_of(d.path()).unwrap();
        std::fs::remove_file(d.path().join(".gitignore")).unwrap();
        let c = tree_of(d.path()).unwrap();
        let mut budget = MAX_PATCHES;
        let (files, _) = diff(d.path(), d.path(), &a, &b, &mut budget);
        assert_eq!(files[0].status, ChangeStatus::Modified);
        assert!(files[0].cut && files[0].patch.len() <= MAX_PATCH);
        let (files, _) = diff(d.path(), d.path(), &b, &c, &mut MAX_PATCHES.clone());
        assert_eq!(files[0].status, ChangeStatus::Deleted);
    }
}
