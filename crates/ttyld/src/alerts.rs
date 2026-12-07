//! Which events deserve a notification (docs/DESIGN.md, "Notifications").
//!
//! Decided here once, so the Mac and a paired phone tap you on the
//! shoulder for the same things. ttyld publishes each as an `alert`
//! event; every client still applies its own settings and noise rules
//! (a box you're already looking at, a burst from one mate).

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::broadcast;
use ttyl_api::api::{
    AlertKind, AlertView, ApprovalView, IntegrationState, MateView, MergeState, MessageView, Role,
    StreamEvent,
};
use ttyl_api::Status;

use ttyl_api::i18n::{tr, trf};

use crate::util::now_ms;

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    /// A question or approval that has waited this long gets one reminder.
    pub ask_reminder: Duration,
    /// One summary per group message, this long after the first reply.
    pub group_summary: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            ask_reminder: Duration::from_secs(5 * 60),
            group_summary: Duration::from_secs(8),
        }
    }
}

#[derive(Default)]
struct GroupTally {
    msgs: Vec<String>,
    replied: u32,
    passed: u32,
    scheduled: bool,
}

#[derive(Default)]
struct State {
    mates: HashMap<String, MateView>,
    /// Pending approvals: id -> mate id.
    approvals: HashMap<String, String>,
    groups: BTreeMap<String, GroupTally>,
    /// Recent prompts sent by routines, so their replies read "is ready".
    routine_prompts: VecDeque<String>,
    /// Merge cards already announced, so a retry doesn't buzz twice.
    merges_seen: HashSet<String>,
    next: u64,
}

impl State {
    fn name_of(&self, id: &str) -> String {
        self.mates
            .get(id)
            .map(|c| c.name.clone().unwrap_or_else(|| format!("#{}", c.number)))
            .unwrap_or_else(|| tr("A mate").into())
    }

    fn has_approval(&self, mate_id: &str) -> bool {
        self.approvals.values().any(|m| m == mate_id)
    }
}

pub struct Alerter {
    state: Mutex<State>,
    events: broadcast::Sender<StreamEvent>,
    timing: Timing,
    prefix: String,
}

fn first_line(s: &str) -> &str {
    s.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
}

impl Alerter {
    pub fn new(
        events: broadcast::Sender<StreamEvent>,
        mates: Vec<MateView>,
        approvals: Vec<ApprovalView>,
        timing: Timing,
    ) -> Arc<Self> {
        let state = State {
            mates: mates.into_iter().map(|m| (m.id.clone(), m)).collect(),
            approvals: approvals.into_iter().map(|a| (a.id, a.mate_id)).collect(),
            ..Default::default()
        };
        Arc::new(Self {
            state: Mutex::new(state),
            events,
            timing,
            prefix: format!("al{:x}", now_ms()),
        })
    }

    /// Watches ttyld's events and publishes alerts until the channel closes.
    pub fn start(self: &Arc<Self>) {
        let mut rx = self.events.subscribe();
        let me = Arc::clone(self);
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => me.on_event(&ev),
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(
        &self,
        st: &mut State,
        kind: AlertKind,
        mate_id: Option<&str>,
        title: String,
        body: &str,
        about: Option<&str>,
    ) {
        // A mate put off with ⌘L keeps quiet until it comes back.
        if mate_id
            .and_then(|id| st.mates.get(id))
            .is_some_and(|m| m.later_until.is_some())
        {
            return;
        }
        st.next += 1;
        let alert = AlertView {
            id: format!("{}-{}", self.prefix, st.next),
            kind,
            mate_id: mate_id.map(str::to_owned),
            title,
            body: body.to_owned(),
            about: about.map(str::to_owned),
            at: now_ms(),
        };
        let _ = self.events.send(StreamEvent::Alert { alert });
    }

    pub fn on_event(self: &Arc<Self>, ev: &StreamEvent) {
        let mut st = self.lock();
        match ev {
            StreamEvent::Snapshot { mates, approvals } => {
                st.mates = mates.iter().map(|m| (m.id.clone(), m.clone())).collect();
                st.approvals = approvals
                    .iter()
                    .map(|a| (a.id.clone(), a.mate_id.clone()))
                    .collect();
            }
            // A peer's mate whose host went offline (docs/HOSTS.md): its
            // last known status stands, so it doesn't buzz again for an
            // ask or error already announced when the host is back.
            StreamEvent::Mate { mate } if mate.status == Status::Unreachable => {
                let was = st.mates.get(&mate.id).map(|p| p.status);
                let mut m = mate.clone();
                if let Some(s) = was {
                    m.status = s;
                }
                st.mates.insert(mate.id.clone(), m);
            }
            // A peer's mate the hub sees for the first time (it just
            // connected): what it was doing before is no news, as for
            // this ttyld's own mates at startup.
            StreamEvent::Mate { mate }
                if mate.host.is_some() && !st.mates.contains_key(&mate.id) =>
            {
                st.mates.insert(mate.id.clone(), mate.clone());
            }
            StreamEvent::Mate { mate } => {
                let prev = st.mates.insert(mate.id.clone(), mate.clone());
                let was_back = prev.as_ref().is_some_and(|p| p.back);
                let was = prev.map(|p| p.status);
                // Back from Later with nothing new to say for itself: one
                // tap. An ask or error that woke it announces itself below.
                if mate.back && !was_back && !matches!(mate.status, Status::Ask | Status::Error) {
                    let title = trf(
                        "{name} is back from later",
                        &[("name", &st.name_of(&mate.id))],
                    );
                    let body = mate
                        .last_reply
                        .as_deref()
                        .or(mate.status_note.as_deref())
                        .unwrap_or(tr("You put this off until now."))
                        .to_owned();
                    self.emit(&mut st, AlertKind::Note, Some(&mate.id), title, &body, None);
                }
                if mate.status == Status::Error && was != Some(Status::Error) {
                    let title = trf("{name} hit a problem", &[("name", &st.name_of(&mate.id))]);
                    let body = mate
                        .status_note
                        .as_deref()
                        .unwrap_or(tr("Open its box to see what failed."));
                    self.emit(&mut st, AlertKind::Error, Some(&mate.id), title, body, None);
                }
                if mate.status == Status::Ask && was != Some(Status::Ask) {
                    // An approval or a merge card announces itself; a
                    // question is the mate's own `set_status blocked`.
                    let merge = mate.status_note.as_deref() == Some("waiting for your merge");
                    if !st.has_approval(&mate.id) && !merge {
                        let title =
                            trf("{name} has a question", &[("name", &st.name_of(&mate.id))]);
                        let body = mate
                            .status_note
                            .as_deref()
                            .unwrap_or(tr("Open its box to answer."));
                        self.emit(
                            &mut st,
                            AlertKind::Question,
                            Some(&mate.id),
                            title,
                            body,
                            None,
                        );
                    }
                    self.remind_if_still_asking(mate.id.clone(), mate.status_since);
                }
            }
            StreamEvent::MateClosed { id } => {
                st.mates.remove(id);
            }
            StreamEvent::Approval { approval } => {
                // A peer sends its pending ones again when it reconnects.
                if st
                    .approvals
                    .insert(approval.id.clone(), approval.mate_id.clone())
                    .is_some()
                {
                    return;
                }
                let title = trf(
                    "{name} needs a yes",
                    &[("name", &st.name_of(&approval.mate_id))],
                );
                let body = format!(
                    "{}: {}",
                    approval.tool_name,
                    first_line(&approval.input_preview)
                );
                self.emit(
                    &mut st,
                    AlertKind::Approval,
                    Some(&approval.mate_id),
                    title,
                    &body,
                    Some(&approval.id),
                );
            }
            StreamEvent::ApprovalResolved { id, .. } => {
                st.approvals.remove(id);
            }
            StreamEvent::Message { message } => self.on_message(&mut st, message),
            StreamEvent::Passed { msg_id, .. } => {
                if let Some(g) = group_of(&st, msg_id) {
                    self.on_group_activity(&mut st, &g, false);
                }
            }
            StreamEvent::Merge { merge } => {
                let fresh =
                    merge.state == MergeState::Open && st.merges_seen.insert(merge.id.clone());
                if fresh {
                    let title = trf(
                        "{name} asks you to merge {pr}",
                        &[
                            ("name", &st.name_of(&merge.mate_id)),
                            ("pr", &format!("{}#{}", merge.repo, merge.number)),
                        ],
                    );
                    self.emit(
                        &mut st,
                        AlertKind::Approval,
                        Some(&merge.mate_id),
                        title,
                        first_line(&merge.summary),
                        Some(&merge.id),
                    );
                }
            }
            StreamEvent::Routine { routine } => {
                // A routine that just ran but couldn't send says why; a
                // sent one speaks through its mate's reply.
                let fresh = routine.last_run_at.is_some_and(|t| now_ms() - t < 15_000);
                if let (true, Some(result)) = (fresh, routine.last_result.as_deref()) {
                    if result != "sent" {
                        let title =
                            trf("Routine for {name} didn't run", &[("name", &routine.mate)]);
                        self.emit(
                            &mut st,
                            AlertKind::Routine,
                            None,
                            title,
                            result.trim_start_matches("skipped: "),
                            Some(&routine.id),
                        );
                    }
                }
            }
            StreamEvent::Notify {
                mate_id,
                title,
                body,
            } => {
                let name = st.name_of(mate_id);
                let title = match title {
                    Some(t) => format!("{name}: {t}"),
                    None => name,
                };
                self.emit(&mut st, AlertKind::Note, Some(mate_id), title, body, None);
            }
            StreamEvent::Integration { integration: i } => {
                let alert = match i.state {
                    IntegrationState::Connected => Some((
                        trf("{name} is connected", &[("name", &i.name)]),
                        AlertKind::Note,
                    )),
                    IntegrationState::Expired => Some((
                        trf("{name} needs you to sign in again", &[("name", &i.name)]),
                        AlertKind::Error,
                    )),
                    IntegrationState::Error => Some((
                        trf("{name} didn't connect", &[("name", &i.name)]),
                        AlertKind::Error,
                    )),
                    _ => None,
                };
                if let Some((title, kind)) = alert {
                    let body = match (&i.note, i.state) {
                        (Some(note), IntegrationState::Expired | IntegrationState::Error) => {
                            first_line(note).to_owned()
                        }
                        _ => trf(
                            "Mates in {profile} can use it from now on.",
                            &[("profile", &i.profile)],
                        ),
                    };
                    self.emit(&mut st, kind, None, title, &body, None);
                }
            }
            _ => {}
        }
    }

    fn on_message(self: &Arc<Self>, st: &mut State, m: &MessageView) {
        // A wrap-up and the mate's answer to it show in the box only.
        if m.wrap_up {
            return;
        }
        match m.role {
            Role::User => {
                if m.routine.is_some() {
                    st.routine_prompts.push_back(m.id.clone());
                    if st.routine_prompts.len() > 50 {
                        st.routine_prompts.pop_front();
                    }
                }
                if let Some(g) = &m.group {
                    st.groups
                        .entry(g.clone())
                        .or_default()
                        .msgs
                        .push(m.id.clone());
                    if st.groups.len() > 50 {
                        if let Some(oldest) = st.groups.keys().next().cloned() {
                            st.groups.remove(&oldest);
                        }
                    }
                }
            }
            Role::Mate => {
                let group = m.reply_to.as_ref().and_then(|r| group_of(st, r));
                let routine = m
                    .reply_to
                    .as_ref()
                    .is_some_and(|r| st.routine_prompts.contains(r));
                let name = st.name_of(&m.mate_id);
                match group {
                    Some(g) => self.on_group_activity(st, &g, true),
                    None if routine => self.emit(
                        st,
                        AlertKind::Routine,
                        Some(&m.mate_id),
                        trf("{name} is ready", &[("name", &name)]),
                        first_line(&m.text),
                        Some(&m.id),
                    ),
                    None => self.emit(
                        st,
                        AlertKind::Reply,
                        Some(&m.mate_id),
                        name,
                        first_line(&m.text),
                        Some(&m.id),
                    ),
                }
            }
            Role::System => {}
        }
    }

    /// Counts group replies and passes, and publishes one summary a few
    /// seconds after the first one.
    fn on_group_activity(self: &Arc<Self>, st: &mut State, group: &str, replied: bool) {
        let Some(g) = st.groups.get_mut(group) else {
            return;
        };
        if replied {
            g.replied += 1;
        } else {
            g.passed += 1;
        }
        if g.scheduled {
            return;
        }
        g.scheduled = true;
        let me = Arc::clone(self);
        let group = group.to_owned();
        let wait = self.timing.group_summary;
        tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let mut st = me.lock();
            let Some(g) = st.groups.get(&group) else {
                return;
            };
            let body = if g.passed > 0 {
                trf(
                    "{replied} replied, {passed} passed",
                    &[
                        ("replied", &g.replied.to_string()),
                        ("passed", &g.passed.to_string()),
                    ],
                )
            } else if g.replied == 1 {
                tr("1 mate replied").to_owned()
            } else {
                trf(
                    "{replied} mates replied",
                    &[("replied", &g.replied.to_string())],
                )
            };
            me.emit(
                &mut st,
                AlertKind::Group,
                None,
                "ttyl".into(),
                &body,
                Some(&group),
            );
        });
    }

    /// A while after a mate starts waiting on you, one more nudge if it
    /// still is (docs/DESIGN.md, "Escalation").
    fn remind_if_still_asking(self: &Arc<Self>, id: String, since: i64) {
        let me = Arc::clone(self);
        let wait = self.timing.ask_reminder;
        tokio::spawn(async move {
            tokio::time::sleep(wait).await;
            let mut st = me.lock();
            let Some(c) = st.mates.get(&id) else {
                return;
            };
            if c.status != Status::Ask || c.status_since != since {
                return;
            }
            let body = if st.has_approval(&id) {
                tr("An approval is still waiting in its box.").to_owned()
            } else {
                c.status_note
                    .clone()
                    .unwrap_or_else(|| tr("Still waiting on your answer.").into())
            };
            let title = trf("{name} is still waiting", &[("name", &st.name_of(&id))]);
            me.emit(&mut st, AlertKind::Reminder, Some(&id), title, &body, None);
        });
    }
}

fn group_of(st: &State, msg_id: &str) -> Option<String> {
    st.groups
        .iter()
        .find(|(_, g)| g.msgs.iter().any(|m| m == msg_id))
        .map(|(id, _)| id.clone())
}

#[cfg(test)]
mod tests;
