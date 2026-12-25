use std::process::Command;
use std::time::{Duration, Instant};

use ttyl_api::channel::CrewAssignment;

use super::crew_queue::{by_hand, free, queued, said, taken_by, team_on};
use super::*;
use crate::core::factory::Handing;
use crate::core::{crew_claims as claims, crew_queue::StageTarget};
use crate::engine::{Engine, LaunchSpec};

const TASK: &str = "Draft a two-part report";
const QUEUED: &str = "Summarize the supplied release note";
const COST: Duration = Duration::from_millis(150);

struct FastWorker;

impl Engine for FastWorker {
    fn start(&self, _: &LaunchSpec) -> anyhow::Result<()> {
        Ok(())
    }

    fn stop(&self, _: &str) {}

    fn alive(&self, _: &str) -> Option<bool> {
        None
    }

    fn quick_command(&self) -> Option<Command> {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            r#"input=$(cat)
               case "$input" in
                 *'part C'*'"model":"codex/gpt-5.5-codex-mini"'*)
                   printf '{"text":"draft C"}\n'
                   exit 0 ;;
                 *'"model":"haiku"'*) ;;
                 *) exit 1 ;;
               esac
               case "$input" in
                 *'part A'*) answer='draft A' ;;
                 *'part B'*) answer='draft B' ;;
                 *'release note'*)
                   until test -f release; do sleep 0.01; done
                   answer='release draft' ;;
                 *) exit 1 ;;
               esac
               sleep 0.15
               printf '{"text":"%s"}\n' "$answer""#,
        ]);
        Some(command)
    }
}

struct Harness {
    f: Fixture,
    parent: String,
    conn: u64,
    rx: mpsc::UnboundedReceiver<DaemonFrame>,
    sender: String,
}

impl Harness {
    fn new() -> Self {
        Self::with("2", None)
    }

    fn with(rule: &str, model: Option<&str>) -> Self {
        let f = fixture_with_engine(Arc::new(FastWorker));
        team_on(&f);
        by_hand(&f);
        f.core
            .save_crew_map(
                1,
                &format!("stages:\n  review:\n    role: review\n    split:\n      subagent: {rule}\n    to:\n      - stage: end\n"),
            )
            .unwrap();
        let s = named(&f.core, "eng", None);
        let (sender_conn, _) = connect(&f.core, &s.id);
        let p = f
            .core
            .create(CreateMate {
                name: Some("review".into()),
                model: model.map(str::to_owned),
                ..Default::default()
            })
            .unwrap();
        let (conn, mut rx) = connect(&f.core, &p.id);
        said(&f, &s.id, sender_conn, "review", TASK);
        assert!(events(&mut rx).iter().any(|(text, _)| text.contains(TASK)));
        Self {
            f,
            parent: p.id,
            conn,
            rx,
            sender: s.id,
        }
    }

    fn queue(&self, task: &str, needs: &[String]) -> String {
        use crate::core::crew_queue::Routed;
        let mut inner = self.f.core.lock();
        let result = self
            .f
            .core
            .hand_to_stage(
                &mut inner,
                &Handing {
                    from: self.sender.clone(),
                    from_label: "eng".into(),
                    task: task.into(),
                    context: Some("Evidence: ship the picker on Monday.".into()),
                    workspace: 1,
                    run: new_id("r"),
                    at: now_ms(),
                },
                &StageTarget {
                    stage: "review".into(),
                    role: "review".into(),
                },
                needs,
                false,
            )
            .unwrap();
        match result {
            Routed::Queued(_, id) | Routed::Waiting(id) => id,
            _ => panic!("task should wait"),
        }
    }

    fn start(&self, req: u64, assignments: Vec<CrewAssignment>) {
        let epoch = claims::held(&self.f.core.lock().db, &self.parent)
            .unwrap()
            .0;
        assert!(self
            .f
            .core
            .channel_frame(
                &self.parent,
                self.conn,
                ChannelFrame::Delegate {
                    req,
                    epoch: Some(epoch),
                    assignments,
                }
            )
            .is_none());
    }

    async fn result(&mut self, req: u64) -> std::result::Result<String, String> {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match self.rx.recv().await.unwrap() {
                    DaemonFrame::Answer { req: id, text } if id == req => return Ok(text),
                    DaemonFrame::Ack {
                        req: id,
                        ok: false,
                        error,
                        ..
                    } if id == req => return Err(error.unwrap()),
                    _ => {}
                }
            }
        })
        .await
        .unwrap()
    }

    fn enter_next_session(&mut self) {
        answer_wrap_up(
            &self.f.core,
            &self.parent,
            self.conn,
            &mut self.rx,
            "Verified the first task.",
        );
        self.f
            .core
            .wait_started(&self.parent, Duration::from_secs(5));
        (self.conn, self.rx) = connect(&self.f.core, &self.parent);
    }

    fn complete(&self) {
        free(&self.f, &self.parent, self.conn);
        let frame = self.f.core.channel_frame(
            &self.parent,
            self.conn,
            ChannelFrame::Complete {
                req: 9,
                epoch: None,
                note: Some("Verified against supplied evidence".into()),
                outcome: None,
            },
        );
        assert!(matches!(frame, Some(DaemonFrame::Ack { ok: true, .. })));
    }
}

fn assignment(id: Option<&str>, instructions: &str) -> CrewAssignment {
    CrewAssignment {
        task_id: id.map(str::to_owned),
        instructions: instructions.into(),
    }
}

#[tokio::test]
async fn splits_one_claim_into_two_workers_and_parent_closes_it() {
    let mut h = Harness::new();
    let began = Instant::now();
    h.start(
        1,
        vec![assignment(None, "part A"), assignment(None, "part B")],
    );
    let draft = h.result(1).await.unwrap();
    let split_elapsed = began.elapsed();
    assert!(
        draft.contains("draft A") && draft.contains("draft B"),
        "{draft}"
    );
    assert!(claims::held(&h.f.core.lock().db, &h.parent).is_some());
    h.complete();
    assert!(claims::held(&h.f.core.lock().db, &h.parent).is_none());
    eprintln!(
        "split first dispatch at start, verified completion {:?}, drafts {:?}",
        began.elapsed(),
        split_elapsed
    );

    let mut serial = Harness::new();
    let began = Instant::now();
    serial.start(1, vec![assignment(None, "part A")]);
    assert!(serial.result(1).await.unwrap().contains("draft A"));
    serial.start(2, vec![assignment(None, "part B")]);
    assert!(serial.result(2).await.unwrap().contains("draft B"));
    serial.complete();
    eprintln!(
        "serial first dispatch at start, verified completion {:?}",
        began.elapsed()
    );
}

#[tokio::test]
async fn prepares_backlog_once_and_keeps_normal_pickup_and_completion() {
    let mut h = Harness::new();
    let began = Instant::now();
    let id = h.queue(QUEUED, &[]);
    h.start(1, vec![assignment(Some(&id), "Summarize the release note")]);
    // Wait until the async handler acquires its reservation before racing a
    // normal drain or another request. The draft must not close the task.
    tokio::time::timeout(Duration::from_secs(2), async {
        while h.f.core.lock().delegating.is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let first_work = began.elapsed();
    let peer = named(&h.f.core, "review-2", None);
    let (_peer_conn, _peer_rx) = connect(&h.f.core, &peer.id);
    assert!(crate::core::crew_queue::has_free_lane(
        &h.f.core.lock(),
        &peer.id
    ));
    assert!(h
        .f
        .core
        .on_next(&peer.id, None)
        .unwrap()
        .contains("Nothing is waiting"));
    // Keep the new peer out of the pickup after the reservation releases.
    // While free it must not get past the reservation in drain_queues.
    h.f.core.drain_queues();
    assert!(taken_by(&h.f, QUEUED).is_none());
    h.f.core.archive(&peer.id).unwrap();
    h.start(2, vec![assignment(Some(&id), "Duplicate release note")]);
    assert!(h.result(2).await.unwrap_err().contains("busy"));
    std::fs::write(h.f._dir.path().join("data/quick/release"), []).unwrap();
    let draft = h.result(1).await.unwrap();
    assert!(draft.contains("release draft"), "{draft}");
    assert_eq!(queued(&h.f), [QUEUED]);
    assert!(taken_by(&h.f, QUEUED).is_none());
    tokio::time::sleep_until((began + COST * 2).into()).await;
    h.complete();
    h.f.core.drain_queues();
    let claim_time = began.elapsed();
    assert_eq!(taken_by(&h.f, QUEUED).as_deref(), Some(h.parent.as_str()));
    h.enter_next_session();
    assert!(events(&mut h.rx)
        .iter()
        .any(|(text, _)| text.contains("release draft")));
    h.complete();
    assert!(queued(&h.f).is_empty());
    assert_eq!(
        h.f.core
            .lock()
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE task_id = ?1",
                [&id],
                |r| r.get::<_, u32>(0)
            )
            .unwrap(),
        1
    );
    eprintln!("backlog delegated first work {first_work:?}, first claim {claim_time:?}, verified completion {:?}", began.elapsed());

    let mut serial = Harness::new();
    let began = Instant::now();
    serial.queue(QUEUED, &[]);
    // Same time spent on the initial task, then the backlog starts.
    tokio::time::sleep(COST * 2).await;
    serial.complete();
    serial.f.core.drain_queues();
    let claim_time = began.elapsed();
    serial.enter_next_session();
    tokio::time::sleep(COST).await; // Work that the draft performed earlier.
    serial.complete();
    eprintln!(
        "backlog serial first work and claim {claim_time:?}, verified completion {:?}",
        began.elapsed()
    );
}

#[tokio::test]
async fn rejects_dependency_chains_and_crew_off() {
    let mut h = Harness::new();
    let upstream = h.queue("Upstream", &[]);
    let downstream = h.queue("Downstream", std::slice::from_ref(&upstream));
    for id in [&upstream, &downstream] {
        h.start(1, vec![assignment(Some(id), "Summarize the release note")]);
        assert!(h.result(1).await.unwrap_err().contains("not independent"));
    }
    h.f.core
        .lock()
        .db
        .execute("UPDATE workspaces SET crew = 0", [])
        .unwrap();
    h.start(1, vec![assignment(None, "part A")]);
    assert!(h.result(1).await.unwrap_err().contains("Crew is off"));
}

#[tokio::test]
async fn numeric_capacity_opts_in_and_codex_uses_its_catalog_mini() {
    let mut legacy = Harness::with("quick read-only lookups", None);
    legacy.start(1, vec![assignment(None, "part A")]);
    assert!(legacy
        .result(1)
        .await
        .unwrap_err()
        .contains("no numeric subagent capacity"));

    let mut codex = Harness::with("1", Some("codex/gpt-5.5"));
    codex.start(
        1,
        vec![assignment(None, "part C"), assignment(None, "part B")],
    );
    assert!(codex.result(1).await.unwrap_err().contains("1 to 1"));
    codex.start(2, vec![assignment(None, "part C")]);
    assert!(codex.result(2).await.unwrap().contains("draft C"));
    codex.complete();
}
