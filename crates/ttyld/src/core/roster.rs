//! A workspace's roster (docs/PROJECTS-PHASE-3.md, 3.3): its own mates plus
//! the global mates the owner invited in. Names are unique within a roster,
//! and a name said in a workspace reaches only a mate in its roster. A
//! global mate keeps one memory and one journal, and works in whichever
//! workspace its current session belongs to: its own or one it is invited
//! into.

use super::*;

impl Record {
    /// Whether it is in workspace `n`'s roster: its own, or invited in.
    pub(super) fn in_roster(&self, n: u32) -> bool {
        self.workspace == n || self.invited.contains(&n)
    }

    /// The workspaces whose roster it is in: its own, then its invites.
    pub(super) fn rosters(&self) -> impl Iterator<Item = u32> + '_ {
        std::iter::once(self.workspace).chain(self.invited.iter().copied())
    }

    /// Where a new session of its starts for work in workspace `n`: there
    /// when it is in that roster, otherwise its own workspace.
    pub(super) fn starts_in(&self, n: u32) -> u32 {
        if self.in_roster(n) {
            n
        } else {
            self.workspace
        }
    }
}

/// Workspace `n`'s roster: its open mates, own and invited.
pub(super) fn roster(inner: &Inner, n: u32) -> impl Iterator<Item = &Live> {
    inner
        .live
        .values()
        .filter(move |l| !l.closing && l.rec.in_roster(n))
}

/// Gives each open mate its invites.
pub(super) fn load_invites(
    db: &Connection,
    live: &mut HashMap<String, Live>,
) -> rusqlite::Result<()> {
    let mut stmt = db.prepare("SELECT workspace, mate_id FROM roster_invites")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, String>(1)?)))?;
    for row in rows {
        let (n, mate) = row?;
        if let Some(l) = live.get_mut(&mate) {
            l.rec.invited.insert(n);
        }
    }
    Ok(())
}

impl Core {
    /// Invites a global mate into workspace `n`'s roster
    /// (`POST /v1/workspaces/{n}/roster`). Refused for a mate that isn't
    /// global, and for one whose name a mate in that roster has. A mate
    /// already in the roster stays as it is.
    pub fn invite(&self, n: u32, mate_id: &str) -> Result<MateView> {
        workspaces::check_n(n)?;
        let mut inner = self.lock();
        let rec = &open_live(&inner, mate_id)?.rec;
        if !rec.global {
            return Err(CoreError::Conflict(format!(
                "{} isn't a global mate: make it global first",
                Self::who(&inner, mate_id)
            )));
        }
        if !rec.in_roster(n) {
            if let Some(name) = rec.name.clone() {
                if name_taken(&inner, &name, n, Some(mate_id)) {
                    return Err(CoreError::Conflict(format!(
                        "{} already has a mate named `{name}`; rename one first",
                        workspaces::title(&inner.db, n)
                    )));
                }
            }
            workspaces::ensure(&inner.db, n)?;
            inner.db.execute(
                "INSERT OR IGNORE INTO roster_invites (workspace, mate_id, invited_at)
                 VALUES (?1, ?2, ?3)",
                params![n, mate_id, now_ms()],
            )?;
            inner.live.get_mut(mate_id).unwrap().rec.invited.insert(n);
            Self::audit(&inner, "mate_invite", Some(mate_id), &n.to_string());
        }
        Ok(self.publish_mate(&inner, mate_id))
    }

    /// Takes an invited mate out of workspace `n`'s roster
    /// (`DELETE /v1/workspaces/{n}/roster/{mate_id}`). Refused while its
    /// current session is in that workspace, and for its own workspace. A
    /// mate that isn't invited there stays as it is.
    pub fn uninvite(&self, n: u32, mate_id: &str) -> Result<MateView> {
        workspaces::check_n(n)?;
        let mut inner = self.lock();
        let rec = open_live(&inner, mate_id)?.rec.clone();
        if rec.workspace == n {
            return Err(CoreError::Conflict(format!(
                "{} is {}'s own mate: move it instead",
                Self::who(&inner, mate_id),
                workspaces::title(&inner.db, n)
            )));
        }
        if rec.invited.contains(&n) {
            if sessions::runs_in(&inner.db, &rec) == n {
                return Err(CoreError::Conflict(format!(
                    "{} is working in {} now: clear it into another workspace first",
                    Self::who(&inner, mate_id),
                    workspaces::title(&inner.db, n)
                )));
            }
            Self::drop_invite(&mut inner, mate_id, n)?;
        }
        Ok(self.publish_mate(&inner, mate_id))
    }

    /// Makes the mate global, or a mate of its own workspace only
    /// (`PATCH /v1/mates/{id} {global}`). Turning it off is refused while
    /// it is invited anywhere; a helper can't be global.
    pub(super) fn set_global(&self, inner: &mut Inner, id: &str, global: bool) -> Result<()> {
        let rec = &open_live(inner, id)?.rec;
        if rec.global == global {
            return Ok(());
        }
        if rec.parent.is_some() {
            return Err(CoreError::BadRequest("a helper can't be global".into()));
        }
        if !rec.invited.is_empty() {
            let list: Vec<String> = rec
                .invited
                .iter()
                .map(|&n| workspaces::title(&inner.db, n))
                .collect();
            return Err(CoreError::Conflict(format!(
                "{} is invited into {}: remove it there first",
                Self::who(inner, id),
                list.join(", ")
            )));
        }
        inner.db.execute(
            "UPDATE mates SET global = ?2 WHERE id = ?1",
            params![id, global],
        )?;
        inner.live.get_mut(id).unwrap().rec.global = global;
        Self::audit(
            inner,
            "mate_global",
            Some(id),
            if global { "on" } else { "off" },
        );
        Ok(())
    }

    /// Takes the mate out of workspace `n`'s roster.
    pub(super) fn drop_invite(inner: &mut Inner, id: &str, n: u32) -> rusqlite::Result<()> {
        inner.db.execute(
            "DELETE FROM roster_invites WHERE workspace = ?1 AND mate_id = ?2",
            params![n, id],
        )?;
        let invited = inner
            .live
            .get_mut(id)
            .is_some_and(|l| l.rec.invited.remove(&n));
        if invited {
            Self::audit(inner, "mate_uninvite", Some(id), &n.to_string());
        }
        Ok(())
    }

    /// Takes the mate out of every roster but its own workspace's.
    pub(super) fn drop_invites(inner: &mut Inner, id: &str) -> rusqlite::Result<()> {
        let invited: Vec<u32> = inner
            .live
            .get(id)
            .map(|l| l.rec.invited.iter().copied().collect())
            .unwrap_or_default();
        for n in invited {
            Self::drop_invite(inner, id, n)?;
        }
        Ok(())
    }

    /// The mate's label for a message: `#4 research`.
    fn who(inner: &Inner, id: &str) -> String {
        inner
            .live
            .get(id)
            .map(Live::label)
            .unwrap_or_else(|| id.into())
    }

    /// Sends the mate's view on the stream, and returns it.
    pub(super) fn publish_mate(&self, inner: &Inner, id: &str) -> MateView {
        let view = Self::view(inner, inner.live.get(id).unwrap());
        self.emit(StreamEvent::Mate { mate: view.clone() });
        view
    }
}
