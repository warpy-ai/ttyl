//! The owner's answers to the router's "no free mate" card (#660): Start
//! another mate of the stage's role, Send the waiting run to another mate, or
//! Not now. The card is a `status` message in state `proposal`
//! (core/router_chat.rs); an answer moves it to `started`, `sent` or
//! `declined` and sends it again with the same id.

use rusqlite::{params, OptionalExtension};
use ttyl_api::api::{CreateMate, ProposalAnswer, ProposalAnswered};

use super::crew_queue::{claim, next_name, role_mates};
use super::factory::{self, Handing};
use super::*;

impl Core {
    pub fn answer_proposal(
        &self,
        n: u32,
        card: &str,
        answer: ProposalAnswer,
    ) -> Result<ProposalAnswered> {
        workspaces::check_n(n)?;
        let done = match answer {
            ProposalAnswer::NotNow => {
                let inner = self.lock();
                router_chat::open_proposal(&inner.db, n, card)?;
                router_chat::answer_proposal(&inner.db, card, "declined");
                ProposalAnswered {
                    state: "declined".into(),
                    mate_id: None,
                    label: None,
                }
            }
            ProposalAnswer::Start { model, profile } => {
                self.start_for_proposal(n, card, model, profile)?
            }
            ProposalAnswer::Send { mate_id } => self.send_for_proposal(n, card, &mate_id)?,
        };
        self.flush_router_chat();
        self.drain_queues();
        Ok(done)
    }

    /// Resolve the stage and role of an open proposal.
    ///
    /// `need_waiting` is false for Start: the owner asked for a mate, and the
    /// queue may have drained between the card showing and the click (#951).
    /// Sending needs a waiting run to hand over.
    fn proposal_stage(
        &self,
        inner: &Inner,
        n: u32,
        card: &str,
        need_waiting: bool,
    ) -> Result<(String, String)> {
        let (run, stage) = router_chat::open_proposal(&inner.db, n, card)?;
        let stage = if stage.is_empty() {
            inner
                .db
                .query_row(
                    "SELECT stage FROM crew_queue WHERE workspace = ?1 AND run = ?2 LIMIT 1",
                    params![n, run],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or_default()
        } else {
            stage
        };
        if need_waiting {
            let waiting: bool = inner.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM crew_queue WHERE workspace = ?1 AND stage = ?2)",
                params![n, stage],
                |r| r.get(0),
            )?;
            if !waiting {
                return Err(CoreError::Conflict(format!(
                    "nothing waits in `{stage}` any more"
                )));
            }
        }
        let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
        let role = map
            .stage(&stage)
            .map(|s| s.role.clone())
            .ok_or_else(|| CoreError::Conflict(format!("the crew map has no stage `{stage}`")))?;
        Ok((stage, role))
    }

    fn start_for_proposal(
        &self,
        n: u32,
        card: &str,
        model: Option<String>,
        profile: Option<String>,
    ) -> Result<ProposalAnswered> {
        let role = {
            let inner = self.lock();
            self.proposal_stage(&inner, n, card, false)?.1
        };
        let started = self.open_for_role(n, &role, profile, model)?;
        let inner = self.lock();
        router_chat::answer_proposal(&inner.db, card, "started");
        Self::audit(&inner, "proposal_start", Some(&started.id), card);
        Ok(ProposalAnswered {
            state: "started".into(),
            mate_id: Some(started.id.clone()),
            label: Some(started.name.clone().unwrap_or(started.id)),
        })
    }

    /// Starts a mate of `role` in workspace `n`, named for the role or
    /// `{role}-N`, which serves the role under any profile. The profile
    /// defaults to its siblings', else the role's own, else `default` (roles
    /// are often mate names, not profiles).
    pub(super) fn open_for_role(
        &self,
        n: u32,
        role: &str,
        profile: Option<String>,
        model: Option<String>,
    ) -> Result<MateView> {
        let (first, profile) = {
            let inner = self.lock();
            let mates = role_mates(&inner, n, role);
            let profile = profile
                .or_else(|| mates.first().map(|l| l.rec.profile.clone()))
                .unwrap_or_else(|| {
                    if self.cfg.profiles_dir.join(role).join("CLAUDE.md").exists() {
                        role.to_owned()
                    } else {
                        "default".into()
                    }
                });
            (next_name(&mates, role), profile)
        };
        for name in std::iter::once(first).chain((2..22).map(|k| format!("{role}-{k}"))) {
            match self.create(CreateMate {
                profile: Some(profile.clone()),
                name: Some(name),
                workspace: Some(n),
                model: model.clone(),
                ..Default::default()
            }) {
                Err(CoreError::Conflict(_)) => continue,
                done => return done,
            }
        }
        Err(CoreError::Conflict(format!(
            "no free name `{role}-N` in workspace {n}"
        )))
    }

    fn send_for_proposal(&self, n: u32, card: &str, mate_id: &str) -> Result<ProposalAnswered> {
        let mut inner = self.lock();
        let (run, _) = router_chat::open_proposal(&inner.db, n, card)?;
        let (stage, role) = self.proposal_stage(&inner, n, card, true)?;
        let l = open_live(&inner, mate_id)?;
        if l.rec.workspace != n {
            return Err(CoreError::Conflict(format!(
                "mate `{mate_id}` isn't in workspace {n}"
            )));
        }
        let label = l.label();
        if crew_claims::working(&inner.db, mate_id).is_some() {
            return Err(CoreError::Conflict(format!(
                "{label} holds a claim: pick a mate with none"
            )));
        }
        // The run on the card, else the oldest waiting in the stage.
        let row: Option<String> = inner
            .db
            .query_row(
                "SELECT id FROM crew_queue WHERE workspace = ?1 AND stage = ?2
                 ORDER BY (run = ?3) DESC, priority DESC, enqueued_at, rowid LIMIT 1",
                params![n, stage, run],
                |r| r.get(0),
            )
            .optional()?;
        let Some(row) = row else {
            return Err(CoreError::Conflict(format!(
                "nothing waits in `{stage}` any more"
            )));
        };
        self.give_queued(&mut inner, &row, &role, mate_id, None)?;
        router_chat::answer_proposal(&inner.db, card, "sent");
        Self::audit(&inner, "proposal_send", Some(mate_id), card);
        drop(inner);
        self.switch_due(Some(mate_id));
        Ok(ProposalAnswered {
            state: "sent".into(),
            mate_id: Some(mate_id.to_owned()),
            label: Some(label),
        })
    }

    /// Hands queue row `row` to `mate_id`, whatever stages it works, with
    /// `note` for it to read. The caller checked the mate, and runs
    /// `switch_due` for it without the lock.
    pub(super) fn give_queued(
        &self,
        inner: &mut Inner,
        row: &str,
        role: &str,
        mate_id: &str,
        note: Option<&str>,
    ) -> Result<()> {
        if super::crew_delegate::reserved(inner, row, now_ms()) {
            return Err(CoreError::Conflict(
                "a fast worker is preparing this task".into(),
            ));
        }
        let (mut h, stage, task_id): (Handing, String, Option<String>) = inner.db.query_row(
            "SELECT workspace, run, from_id, from_label, task, context, handed_at, stage, task_id
             FROM crew_queue WHERE id = ?1",
            [row],
            |r| {
                Ok((
                    Handing {
                        workspace: r.get(0)?,
                        run: r.get(1)?,
                        from: r.get(2)?,
                        from_label: r.get(3)?,
                        task: r.get(4)?,
                        context: r.get(5)?,
                        at: r.get(6)?,
                    },
                    r.get(7)?,
                    r.get(8)?,
                ))
            },
        )?;
        if let Some(note) = note {
            h.context = Some(match h.context.take() {
                Some(c) => format!("{note}\n\n{c}"),
                None => note.to_owned(),
            });
        }
        claim(inner, mate_id, &h, &stage, role, task_id.as_deref());
        super::crew_delegate::with_draft(&inner.db, row, &mut h);
        if let Err(e) = self.receive_handoff(inner, &h, mate_id, None, Some(&stage)) {
            crew_claims::cancel(&inner.db, mate_id, &h.run, "the handoff was not delivered");
            return Err(e);
        }
        crew_claims::bind_session(&inner.db, mate_id, &h.run);
        inner
            .db
            .execute("DELETE FROM crew_queue WHERE id = ?1", [row])?;
        Ok(())
    }
}
