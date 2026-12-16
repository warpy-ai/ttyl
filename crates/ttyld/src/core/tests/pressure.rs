//! Memory pressure (issue #493): the watchdog puts the least recently used
//! mates to sleep a few at a time, never one something waits on; a wake
//! waits and says why; at critical pressure nothing starts beyond what
//! runs (`react`, host.rs).

use super::*;
use crate::host::{Memory, Pressure};
use std::time::Duration;

/// Claude Code, Codex and an ACP agent: every rule holds for each.
const AGENTS: [&str; 3] = ["opus", "codex", "opencode"];

/// A 16 GB machine at `pressure`, half its memory free.
fn at(pressure: Pressure) -> Memory {
    const GIB: u64 = 1 << 30;
    Memory {
        free: Some(8 * GIB),
        total: Some(16 * GIB),
        pressure: Some(pressure),
    }
}

/// A mate on `model` that answered a message and sits idle and read, with
/// its connection and the receiving end of its channel.
pub(super) fn idle_mate(
    f: &Fixture,
    model: &str,
) -> (String, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let m = f
        .core
        .create(CreateMate {
            model: Some(model.into()),
            ..Default::default()
        })
        .unwrap();
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &m.id);
    f.core.send(to(&[&m.id], "hi")).unwrap();
    reply(&f.core, &m.id, conn, "Hi.");
    read(&f.core, &m.id);
    events(&mut rx);
    (m.id, conn, rx)
}

/// A mate busy with a message it hasn't answered, with its connection and
/// channel.
pub(super) fn busy_mate(f: &Fixture) -> (String, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let m = new(&f.core);
    f.core.wait_started(&m.id, Duration::from_secs(10));
    let (conn, rx) = connect(&f.core, &m.id);
    f.core.send(to(&[&m.id], "run the build")).unwrap();
    (m.id, conn, rx)
}

/// Each mate as a letter: `z` asleep, `w` wrapping up to sleep, `.` loaded.
pub(super) fn states<'a>(f: &Fixture, ids: impl IntoIterator<Item = &'a String>) -> String {
    let inner = f.core.lock();
    ids.into_iter()
        .map(|id| {
            let l = &inner.live[id];
            if l.asleep.is_some() {
                'z'
            } else if l.wrap_up.is_some() {
                'w'
            } else {
                '.'
            }
        })
        .collect()
}

fn note(f: &Fixture, id: &str) -> (bool, Status, String) {
    let v = f.core.get(id).unwrap();
    (v.asleep, v.status, v.status_note.unwrap_or_default())
}

#[tokio::test]
async fn pressure_sleeps_the_least_recently_used_mate_first_one_at_a_time() {
    for model in AGENTS {
        let f = fixture();
        f.core.simulate_memory(at(Pressure::Normal));
        let mut mates: Vec<_> = (0..4).map(|_| idle_mate(&f, model)).collect();
        let ids: Vec<String> = mates.iter().map(|(id, _, _)| id.clone()).collect();
        // Used 4, 3, 2 and 1 minutes ago: none has idled past the timer,
        // and three are the most recently used, kept loaded.
        for (i, id) in ids.iter().enumerate() {
            f.core.age(id, 60_000 * (4 - i as i64));
        }
        f.core.tick();
        assert_eq!(states(&f, &ids), "....", "{model}");

        // Under warning the timer no longer protects them, but the three
        // most recently used stay loaded. The least recently used wraps up
        // its session; nothing else goes while it does.
        f.core.simulate_memory(at(Pressure::Warning));
        f.core.tick();
        assert_eq!(states(&f, &ids), "w...", "{model}");
        f.core.tick();
        assert_eq!(states(&f, &ids), "w...", "{model}");
        let (id, conn, rx) = &mut mates[0];
        answer_wrap_up(&f.core, id, *conn, rx, "Said hi.");
        assert_eq!(states(&f, &ids), "z...", "{model}");
        f.core.tick();
        assert_eq!(states(&f, &ids), "z...", "{model}");

        // Under critical the recent ones go too, least recently used first.
        f.core.simulate_memory(at(Pressure::Critical));
        f.core.tick();
        assert_eq!(states(&f, &ids), "zww.", "{model}");
        let (id, conn, rx) = &mut mates[1];
        answer_wrap_up(&f.core, id, *conn, rx, "Said hi.");

        // The pressure eases: the rest stay loaded.
        f.core.simulate_memory(at(Pressure::Normal));
        f.core.tick();
        f.core.tick();
        assert_eq!(states(&f, &ids), "zzw.", "{model}");
    }
}

#[tokio::test]
async fn pressure_never_sleeps_a_mate_something_waits_on() {
    for model in AGENTS {
        let f = fixture();
        f.core.simulate_memory(at(Pressure::Normal));
        let mut mates: Vec<_> = (0..5).map(|_| idle_mate(&f, model)).collect();
        let ids: Vec<String> = mates.iter().map(|(id, _, _)| id.clone()).collect();
        let conn = |i: usize| mates[i].1;
        // The four used longest ago: one asks for an approval, one asks a
        // question, one works on a message, one waits on a background
        // command. The fifth, used last, is free.
        f.core.channel_frame(
            &ids[0],
            conn(0),
            ChannelFrame::PermissionRequest {
                request_id: "p1".into(),
                tool_name: "Bash".into(),
                description: "Push the branch".into(),
                input_preview: "git push origin feat".into(),
                folder: None,
                changes: None,
                reaches: None,
            },
        );
        f.core.channel_frame(
            &ids[1],
            conn(1),
            ChannelFrame::SetStatus {
                req: 1,
                state: ChannelState::Blocked,
                note: Some("which branch?".into()),
                emoji: None,
            },
        );
        f.core.send(to(&[&ids[2]], "now the docs")).unwrap();
        f.core.channel_frame(
            &ids[3],
            conn(3),
            ChannelFrame::Background {
                req: 1,
                running: vec![ttyl_api::channel::BackgroundCommand {
                    id: "b1".into(),
                    command: "npm test".into(),
                    started_at: 1,
                }],
                answered: vec![],
            },
        );
        for (i, id) in ids.iter().enumerate() {
            f.core.age(id, 60_000 * (5 - i as i64));
        }
        assert_eq!(f.core.get(&ids[0]).unwrap().status, Status::Ask, "{model}");
        assert_eq!(f.core.get(&ids[1]).unwrap().status, Status::Ask, "{model}");

        // Critical pressure, tick after tick: only the free one sleeps.
        f.core.simulate_memory(at(Pressure::Critical));
        f.core.tick();
        assert_eq!(states(&f, &ids), "....w", "{model}");
        let (id, conn, rx) = &mut mates[4];
        answer_wrap_up(&f.core, id, *conn, rx, "Said hi.");
        for _ in 0..3 {
            f.core.tick();
        }
        assert_eq!(states(&f, &ids), "....z", "{model}");
    }
}

#[tokio::test]
async fn the_sleeping_stops_where_the_pressure_eases() {
    let f = fixture();
    f.core.simulate_memory(at(Pressure::Normal));
    let mut mates: Vec<_> = (0..6).map(|_| idle_mate(&f, "opus")).collect();
    let ids: Vec<String> = mates.iter().map(|(id, _, _)| id.clone()).collect();
    for (i, id) in ids.iter().enumerate() {
        f.core.age(id, 10_000 * (6 - i as i64));
    }
    // The machine: pressed while more than four mates are loaded, one
    // more than the three kept loaded. A mate
    // takes two ticks to answer its wrap-up, so memory comes back late:
    // sleeping the next one before it does would overshoot.
    let mut asked: HashMap<String, usize> = HashMap::new();
    let mut most_at_once = 0;
    for tick in 0..20 {
        for (id, conn, rx) in &mut mates {
            if asked.get(id.as_str()).is_some_and(|t| tick - t == 2) {
                answer_wrap_up(&f.core, id, *conn, rx, "Said hi.");
            }
        }
        let loaded = ids
            .iter()
            .filter(|id| !f.core.get(id).unwrap().asleep)
            .count();
        f.core.simulate_memory(at(if loaded > 4 {
            Pressure::Warning
        } else {
            Pressure::Normal
        }));
        f.core.tick();
        let s = states(&f, &ids);
        most_at_once = most_at_once.max(s.matches('w').count());
        for (id, c) in ids.iter().zip(s.chars()) {
            if c == 'w' {
                asked.entry(id.clone()).or_insert(tick);
            }
        }
    }
    // The two used longest ago sleep, one at a time; the four most
    // recently used stay loaded.
    assert_eq!(states(&f, &ids), "zz....");
    assert_eq!(most_at_once, 1);
}

#[tokio::test]
async fn under_pressure_a_wake_waits_and_says_why() {
    let f = fixture();
    f.core.simulate_memory(at(Pressure::Normal));
    let (sleeper, conn, mut rx) = idle_mate(&f, "opus");
    // Three mates busy: the floor that runs under pressure.
    let busy: Vec<_> = (0..3).map(|_| busy_mate(&f)).collect();
    f.core.simulate_memory(at(Pressure::Warning));
    f.core.tick();
    answer_wrap_up(&f.core, &sleeper, conn, &mut rx, "Said hi.");
    assert!(f.core.get(&sleeper).unwrap().asleep);

    // A message waits, and its status says why.
    f.core.send(to(&[&sleeper], "one more thing")).unwrap();
    f.core.tick();
    assert_eq!(
        note(&f, &sleeper),
        (
            true,
            Status::Running,
            "memory is under pressure; 1 mate finishing first".into()
        )
    );
    assert!(busy
        .iter()
        .all(|(id, _, _)| !f.core.get(id).unwrap().asleep));

    // The pressure eases: it wakes and gets the message.
    f.core.simulate_memory(at(Pressure::Normal));
    f.core.tick();
    assert!(!f.core.get(&sleeper).unwrap().asleep);
    f.core.wait_started(&sleeper, Duration::from_secs(10));
    let (_conn, mut rx) = connect(&f.core, &sleeper);
    assert_eq!(events(&mut rx).last().unwrap().0, "one more thing");
}

#[tokio::test]
async fn critical_pressure_starts_nothing_beyond_those_running() {
    let f = fixture();
    f.core.simulate_memory(at(Pressure::Normal));
    let (sleeper, conn, mut rx) = idle_mate(&f, "opus");
    let (worker, worker_conn, _worker_rx) = busy_mate(&f);
    f.core.simulate_memory(at(Pressure::Critical));
    f.core.tick();
    answer_wrap_up(&f.core, &sleeper, conn, &mut rx, "Said hi.");
    assert!(f.core.get(&sleeper).unwrap().asleep);

    // One mate runs, under the floor of three that warning pressure keeps,
    // and still the message waits.
    f.core.send(to(&[&sleeper], "hello again")).unwrap();
    assert_eq!(
        note(&f, &sleeper),
        (
            true,
            Status::Running,
            "memory is under pressure; 1 mate finishing first".into()
        )
    );
    // A new mate opens asleep, and a sleeping one can't restart.
    assert!(new(&f.core).asleep);
    assert!(matches!(
        f.core.restart(&sleeper),
        Err(CoreError::Conflict(_))
    ));

    // The busy mate finishes: the sleeper takes its place, so one still
    // runs.
    reply(&f.core, &worker, worker_conn, "Built.");
    f.core.tick();
    assert!(f.core.get(&worker).unwrap().asleep);
    assert!(!f.core.get(&sleeper).unwrap().asleep);
    f.core.wait_started(&sleeper, Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &sleeper);
    assert_eq!(events(&mut rx).last().unwrap().0, "hello again");

    // It answers and sleeps too. With nothing running, one mate may
    // still start, so a message is answered rather than waiting.
    reply(&f.core, &sleeper, conn, "Hi again.");
    f.core.tick();
    answer_wrap_up(&f.core, &sleeper, conn, &mut rx, "Said hi again.");
    f.core.send(to(&[&worker], "and the tests")).unwrap();
    assert!(!f.core.get(&worker).unwrap().asleep);
}

#[tokio::test]
async fn under_warning_pressure_only_a_message_wakes_a_mate_under_the_floor() {
    let f = fixture();
    f.core.simulate_memory(at(Pressure::Normal));
    let (sleeper, conn, mut rx) = idle_mate(&f, "opus");
    let _busy = busy_mate(&f);
    // Warning keeps a recent mate loaded; critical puts it to sleep.
    f.core.simulate_memory(at(Pressure::Critical));
    f.core.tick();
    answer_wrap_up(&f.core, &sleeper, conn, &mut rx, "Said hi.");
    assert!(f.core.get(&sleeper).unwrap().asleep);
    f.core.simulate_memory(at(Pressure::Warning));

    // One runs, under the floor of three. Opening its box doesn't start it
    // ahead of need, as it would with memory to spare; a message does.
    f.core.wake_mate(&sleeper).unwrap();
    assert!(f.core.get(&sleeper).unwrap().asleep);
    f.core.send(to(&[&sleeper], "hello again")).unwrap();
    assert!(!f.core.get(&sleeper).unwrap().asleep);
}
