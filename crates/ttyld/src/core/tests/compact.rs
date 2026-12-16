//! Compacting long idle conversations before their prompt cache lapses
//! (core/compact.rs), alike for Claude, Codex and an ACP agent.

use super::*;
use crate::core::compact::Skip;
use ttyl_api::api::{SubagentStatus, SubagentUpdate};
use ttyl_api::channel::{BackgroundCommand, CompactionEnd, TurnTokens};

const AGENTS: [&str; 3] = ["opus", "codex", "opencode"];
const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;

/// A mate of `model` that has answered one message, with its channel.
fn mate(f: &Fixture, model: &str) -> (MateView, u64, mpsc::UnboundedReceiver<DaemonFrame>) {
    let a = f
        .core
        .create(CreateMate {
            model: Some(model.into()),
            ..Default::default()
        })
        .unwrap();
    f.core
        .wait_started(&a.id, std::time::Duration::from_secs(10));
    let (conn, mut rx) = connect(&f.core, &a.id);
    f.core.send(to(&[&a.id], "read the whole repo")).unwrap();
    reply(&f.core, &a.id, conn, "Read it.");
    let _ = events(&mut rx);
    (a, conn, rx)
}

/// The worker's word that a turn ended: what it read, and what is left.
fn used(
    core: &Arc<Core>,
    id: &str,
    conn: u64,
    read: u64,
    context: u64,
    compaction: Option<CompactionEnd>,
) {
    let ack = core.channel_frame(
        id,
        conn,
        ChannelFrame::TurnUsage {
            req: 9,
            tokens: TurnTokens {
                input: 40,
                cache_read: read,
                cache_write: 1_000,
                output: 300,
            },
            context: Some(context),
            cache_ttl_ms: Some(HOUR as u64),
            compaction,
            cost_usd: None,
        },
    );
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
}

/// How many compactions the worker was asked for since last looked.
fn asked(rx: &mut mpsc::UnboundedReceiver<DaemonFrame>) -> usize {
    let mut n = 0;
    while let Ok(f) = rx.try_recv() {
        n += usize::from(f == DaemonFrame::Compact);
    }
    n
}

fn said(f: &Fixture, id: &str) -> Option<Skip> {
    f.core.lock().live[id].cache.said
}

fn stats_of(f: &Fixture, id: &str) -> super::stats::MateStats {
    f.core
        .stats()
        .mates
        .into_iter()
        .find(|m| m.id == id)
        .unwrap()
}

fn compacts(model: &str) -> bool {
    model != "opencode"
}

#[tokio::test]
async fn a_long_conversation_compacts_in_the_last_minutes_of_its_cache() {
    for model in AGENTS {
        let f = fixture();
        let (a, conn, mut rx) = mate(&f, model);
        used(&f.core, &a.id, conn, 248_000, 250_000, None);
        // The first turn since the session started was a wake's.
        let wake = stats_of(&f, &a.id).first_turn_after_wake.unwrap();
        assert_eq!(
            (wake.cache_read_tokens, wake.fresh_tokens),
            (248_000, 1_040)
        );
        assert_eq!(stats_of(&f, &a.id).context_tokens, Some(250_000));

        f.core.age(&a.id, 50 * MIN);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 0, "{model}: its cache is fresh");
        f.core.age(&a.id, 6 * MIN);
        f.core.compact_due(now_ms());
        if !compacts(model) {
            assert_eq!(asked(&mut rx), 0, "{model}");
            assert_eq!(said(&f, &a.id), Some(Skip::Unable), "{model}");
            continue;
        }
        assert_eq!(asked(&mut rx), 1, "{model}");
        // Asked once, while it runs.
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 0, "{model}");

        used(
            &f.core,
            &a.id,
            conn,
            250_000,
            12_000,
            Some(CompactionEnd::Done),
        );
        let s = stats_of(&f, &a.id);
        assert_eq!(
            (s.compactions, s.context_tokens),
            (1, Some(12_000)),
            "{model}"
        );
        // The compaction is no sign of the owner: the mate's idle clock
        // runs from before it.
        let idle = now_ms() - f.core.lock().live[&a.id].last_activity_at;
        assert!(idle >= 56 * MIN, "{model}: {idle}");
        // Once is enough, until the conversation is long again.
        f.core.age(&a.id, 56 * MIN);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 0, "{model}");

        // The next turn reads the summary, and says how much from cache.
        f.core.send(to(&[&a.id], "and now?")).unwrap();
        reply(&f.core, &a.id, conn, "Now this.");
        used(&f.core, &a.id, conn, 0, 12_600, None);
        let after = stats_of(&f, &a.id).first_turn_after_compaction.unwrap();
        assert_eq!((after.cache_read_tokens, after.fresh_tokens), (0, 1_040));
        assert_eq!(
            after.since_last_turn_ms.map(|ms| ms as i64 >= 56 * MIN),
            Some(true)
        );
    }
}

#[tokio::test]
async fn a_lapsed_cache_or_a_short_conversation_is_left() {
    for model in AGENTS {
        let f = fixture();
        let (a, conn, mut rx) = mate(&f, model);
        used(&f.core, &a.id, conn, 248_000, 250_000, None);
        f.core.age(&a.id, 61 * MIN);
        f.core.compact_due(now_ms());
        assert_eq!(
            asked(&mut rx),
            0,
            "{model}: compacting now reads it all fresh"
        );

        let (b, conn, mut rx) = mate(&f, model);
        used(&f.core, &b.id, conn, 90_000, 100_000, None);
        f.core.age(&b.id, 56 * MIN);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 0, "{model}");
    }
}

#[tokio::test]
async fn whatever_the_mate_is_doing_holds_its_compaction_off() {
    type Hold = fn(&Fixture, &str, u64);
    let holds: [(&str, Hold, Skip); 6] = [
        (
            "a turn",
            |f, id, _| f.core.send(to(&[id], "one more thing")).map(drop).unwrap(),
            Skip::Turn,
        ),
        (
            "an approval",
            |f, id, conn| {
                f.core.channel_frame(
                    id,
                    conn,
                    ChannelFrame::PermissionRequest {
                        request_id: "r1".into(),
                        tool_name: "Bash".into(),
                        description: "Run the tests".into(),
                        input_preview: "bun test".into(),
                        folder: None,
                        changes: None,
                        reaches: None,
                    },
                );
            },
            Skip::Ask,
        ),
        (
            "a queued message",
            |f, id, conn| {
                f.core.channel_frame(
                    id,
                    conn,
                    ChannelFrame::Queue {
                        req: 3,
                        waiting: vec!["m_9".into()],
                        dropped: vec![],
                    },
                );
            },
            Skip::Message,
        ),
        (
            "a background command",
            |f, id, conn| {
                f.core.channel_frame(
                    id,
                    conn,
                    ChannelFrame::Background {
                        req: 3,
                        running: vec![BackgroundCommand {
                            id: "b1".into(),
                            command: "bun run dev".into(),
                            started_at: 1,
                        }],
                        answered: vec![],
                    },
                );
            },
            Skip::Background,
        ),
        (
            "a subagent",
            |f, id, conn| {
                f.core.channel_frame(
                    id,
                    conn,
                    ChannelFrame::Subagent {
                        req: 3,
                        update: Box::new(SubagentUpdate {
                            id: "t1".into(),
                            status: Some(SubagentStatus::Running),
                            description: Some("Find callers".into()),
                            ..Default::default()
                        }),
                    },
                );
            },
            Skip::Subagent,
        ),
        (
            "a wrap-up",
            |f, id, _| f.core.wrap_up(id, wrap_up::After::Sleep).unwrap(),
            Skip::WrapUp,
        ),
    ];
    for model in AGENTS {
        for (what, hold, skip) in holds {
            let f = fixture();
            let (a, conn, mut rx) = mate(&f, model);
            used(&f.core, &a.id, conn, 248_000, 250_000, None);
            f.core.age(&a.id, 56 * MIN);
            hold(&f, &a.id, conn);
            let _ = events(&mut rx);
            f.core.compact_due(now_ms());
            assert_eq!(asked(&mut rx), 0, "{model}, {what}");
            let want = if compacts(model) { skip } else { Skip::Unable };
            assert_eq!(said(&f, &a.id), Some(want), "{model}, {what}");
        }
    }
}

#[tokio::test]
async fn a_sleeping_mate_wakes_to_compact_and_sleeps_again() {
    for model in AGENTS {
        let f = fixture();
        let (a, conn, mut rx) = mate(&f, model);
        used(&f.core, &a.id, conn, 248_000, 250_000, None);
        f.core.age(&a.id, 10 * MIN);
        f.core
            .hibernate_older_than(now_ms(), MIN, MIN, 0, usize::MAX);
        answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Read the repo.");
        assert!(f.core.get(&a.id).unwrap().asleep, "{model}");

        f.core.age(&a.id, 46 * MIN);
        f.core.compact_due(now_ms());
        if !compacts(model) {
            assert!(f.core.get(&a.id).unwrap().asleep, "{model}");
            continue;
        }
        assert!(!f.core.get(&a.id).unwrap().asleep, "{model}");
        // Its worker hears once its channel is up.
        f.core
            .wait_started(&a.id, std::time::Duration::from_secs(10));
        let (conn, mut rx) = connect(&f.core, &a.id);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 1, "{model}");
        used(
            &f.core,
            &a.id,
            conn,
            250_000,
            12_000,
            Some(CompactionEnd::Done),
        );
        f.core.compact_due(now_ms());
        assert!(f.core.get(&a.id).unwrap().asleep, "{model}");
        assert_eq!(stats_of(&f, &a.id).compactions, 1);
    }
}

#[tokio::test]
async fn a_compaction_that_never_ends_is_given_up_and_not_tried_again() {
    for model in ["opus", "codex"] {
        let f = fixture();
        let (a, conn, mut rx) = mate(&f, model);
        used(&f.core, &a.id, conn, 248_000, 250_000, None);
        f.core.age(&a.id, 55 * MIN);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 1, "{model}");
        // The watchdog's clock: ten minutes on, with no answer.
        f.core.compact_due(now_ms() + 11 * MIN);
        assert!(f.core.lock().live[&a.id].cache.running.is_none(), "{model}");
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 0, "{model}");
        assert_eq!(said(&f, &a.id), None, "{model}: it lapsed quietly");
    }
}

#[tokio::test]
async fn a_compaction_then_a_sleep_and_wake_still_counts_as_the_first_turn_after_it() {
    for model in ["opus", "codex"] {
        let f = fixture();
        let (a, conn, mut rx) = mate(&f, model);
        used(&f.core, &a.id, conn, 248_000, 250_000, None);
        f.core.age(&a.id, 10 * MIN);
        f.core
            .hibernate_older_than(now_ms(), MIN, MIN, 0, usize::MAX);
        answer_wrap_up(&f.core, &a.id, conn, &mut rx, "Read the repo.");
        f.core.age(&a.id, 46 * MIN);
        f.core.compact_due(now_ms());
        f.core
            .wait_started(&a.id, std::time::Duration::from_secs(10));
        let (conn, mut rx) = connect(&f.core, &a.id);
        f.core.compact_due(now_ms());
        assert_eq!(asked(&mut rx), 1, "{model}");
        used(
            &f.core,
            &a.id,
            conn,
            250_000,
            12_000,
            Some(CompactionEnd::Done),
        );
        f.core.compact_due(now_ms());
        assert!(f.core.get(&a.id).unwrap().asleep, "{model}");

        // The owner comes back: the mate wakes and takes a real turn.
        f.core.send(to(&[&a.id], "and now?")).unwrap();
        f.core
            .wait_started(&a.id, std::time::Duration::from_secs(10));
        let (conn, _rx) = connect(&f.core, &a.id);
        reply(&f.core, &a.id, conn, "Now this.");
        used(&f.core, &a.id, conn, 0, 12_600, None);
        let s = stats_of(&f, &a.id);
        let after = s.first_turn_after_compaction.unwrap_or_else(|| {
            panic!("{model}: the wake hid the compaction");
        });
        assert_eq!((after.cache_read_tokens, after.fresh_tokens), (0, 1_040));
        assert_eq!(s.first_turn_after_wake, s.first_turn_after_compaction);
    }
}
