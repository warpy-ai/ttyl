//! Auto placement (docs/HOSTS.md, "Placement"): picks the least busy
//! eligible host for a new mate when `CreateMate.host == "auto"`.
//!
//! Eligibility:
//! - online, with a known [`HostView`]
//! - not paused for its owner (`HostView.lending`)
//! - the mate's agent is installed, signed in, and under its usage limit
//! - the workspace's repositories are reachable (`WorkspaceView.hosts`)
//! - below its maximum mates (`mates < max_mates`, with `max_mates > 0`)
//!
//! Score (lower wins):
//! - `mates / max_mates`
//! - penalty for 1-minute CPU load above 70% of cores
//! - penalty for low free memory (< 2 GiB, or < 10% of total memory)
//! - penalty for running on battery
//!
//! A tie (within [`SCORE_EPS`]) goes to the hub so files stay close;
//! among tied peers, fewer running mates then host id breaks the tie.

use ttyl_api::api::{HostView, LimitStatus};

/// 1-minute load / cores above which a host gets a CPU penalty.
pub const CPU_THRESHOLD: f64 = 0.70;
/// Base CPU penalty once load exceeds [`CPU_THRESHOLD`].
pub const CPU_PENALTY_BASE: f64 = 0.25;
/// Additional CPU penalty scaling with excess load above [`CPU_THRESHOLD`].
pub const CPU_PENALTY_SCALE: f64 = 0.50;
/// Free memory below this threshold (2 GiB) counts as low memory.
pub const LOW_MEM_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// Free memory below this fraction of total memory counts as low memory.
pub const LOW_MEM_RATIO: f64 = 0.10;
/// Penalty for low free memory.
pub const LOW_MEM_PENALTY: f64 = 0.50;
/// Penalty for running on battery.
pub const BATTERY_PENALTY: f64 = 0.50;
/// Floating-point tolerance for treating two host scores as a tie.
pub const SCORE_EPS: f64 = 1e-9;

/// One machine considered by auto placement (the hub or a peer).
#[derive(Debug, Clone)]
pub struct Candidate<'a> {
    /// [`ttyl_api::api::LOCAL_HOST`] for the hub, or the peer's id.
    pub id: &'a str,
    /// Display name, used in the placement reason (`"on linux-box, least busy"`).
    pub name: &'a str,
    /// `true` for the hub itself (wins score ties).
    pub is_hub: bool,
    /// Whether the host is currently reachable.
    pub online: bool,
    /// Latest `GET /v1/host` status, if known.
    pub status: Option<&'a HostView>,
}

/// What the new mate requires from a host.
#[derive(Debug, Clone)]
pub struct Need<'a> {
    /// Coding agent id (`claude`, `codex`, `gemini`, …).
    pub agent: &'a str,
    /// Hosts that can reach the workspace's repositories (`WorkspaceView.hosts`).
    pub reachable_hosts: &'a [String],
}

/// Why a candidate host was ruled out by auto placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ineligible {
    Offline,
    NoStatus,
    Paused,
    AgentMissing,
    AgentNotSignedIn,
    AgentLimited,
    RepoUnreachable,
    AtCapacity,
}

impl Ineligible {
    pub fn label(self) -> &'static str {
        match self {
            Self::Offline => "offline",
            Self::NoStatus => "status unknown",
            Self::Paused => "paused for owner",
            Self::AgentMissing => "agent not installed",
            Self::AgentNotSignedIn => "agent not signed in",
            Self::AgentLimited => "agent at usage limit",
            Self::RepoUnreachable => "workspace not reachable",
            Self::AtCapacity => "at max mates",
        }
    }
}

/// The winning host from [`pick`].
#[derive(Debug, Clone, PartialEq)]
pub struct Pick {
    /// [`ttyl_api::api::LOCAL_HOST`] for the hub, or the peer's id.
    pub host_id: String,
    pub host_name: String,
    pub is_hub: bool,
    pub score: f64,
    /// Human-readable reason shown on the mate, e.g. `"on linux-box, least busy"`.
    pub reason: String,
}

/// Checks whether a candidate is eligible to run the mate described by `need`.
pub fn check_eligible<'a>(c: &Candidate<'a>, need: &Need<'_>) -> Result<&'a HostView, Ineligible> {
    if !c.online {
        return Err(Ineligible::Offline);
    }
    let Some(status) = c.status else {
        return Err(Ineligible::NoStatus);
    };
    if !status.lending {
        return Err(Ineligible::Paused);
    }
    if !need.reachable_hosts.iter().any(|h| h == c.id) {
        return Err(Ineligible::RepoUnreachable);
    }
    if status.max_mates == 0 || status.mates >= status.max_mates {
        return Err(Ineligible::AtCapacity);
    }
    let Some(agent) = status.agents.iter().find(|a| a.id == need.agent) else {
        return Err(Ineligible::AgentMissing);
    };
    if !agent.installed {
        return Err(Ineligible::AgentMissing);
    }
    if agent.signed_in != Some(true) {
        return Err(Ineligible::AgentNotSignedIn);
    }
    if agent.limit == Some(LimitStatus::Limited) {
        return Err(Ineligible::AgentLimited);
    }
    Ok(status)
}

/// Computes a host's busyness score (lower is better).
///
/// Assumes `status.max_mates > 0`.
pub fn score(status: &HostView) -> f64 {
    let base = if status.max_mates > 0 {
        status.mates as f64 / status.max_mates as f64
    } else {
        1.0
    };
    let cpu_pen = match status.load_avg {
        Some([load1, _, _]) if load1.is_finite() && load1 > 0.0 => {
            let ratio = load1 / status.cpu_cores.max(1) as f64;
            if ratio > CPU_THRESHOLD {
                CPU_PENALTY_BASE + (ratio - CPU_THRESHOLD).min(1.0) * CPU_PENALTY_SCALE
            } else {
                0.0
            }
        }
        _ => 0.0,
    };
    let mem_pen = match (status.mem_free, status.mem_total) {
        (Some(free), Some(total))
            if free < LOW_MEM_BYTES
                || (total > 0 && (free as f64 / total as f64) < LOW_MEM_RATIO) =>
        {
            LOW_MEM_PENALTY
        }
        (Some(free), None) if free < LOW_MEM_BYTES => LOW_MEM_PENALTY,
        _ => 0.0,
    };
    let batt_pen = if status.on_battery == Some(true) {
        BATTERY_PENALTY
    } else {
        0.0
    };
    base + cpu_pen + mem_pen + batt_pen
}

/// Picks the best eligible host from `candidates`, or returns every
/// candidate's rejection reason when none is eligible.
pub fn pick(
    candidates: &[Candidate<'_>],
    need: &Need<'_>,
) -> Result<Pick, Vec<(String, Ineligible)>> {
    let mut eligible: Vec<(&Candidate<'_>, &HostView, f64)> = Vec::new();
    let mut rejected: Vec<(String, Ineligible)> = Vec::new();

    for c in candidates {
        match check_eligible(c, need) {
            Ok(status) => eligible.push((c, status, score(status))),
            Err(why) => rejected.push((c.name.to_owned(), why)),
        }
    }

    if eligible.is_empty() {
        return Err(rejected);
    }

    eligible.sort_by(|a, b| {
        if (a.2 - b.2).abs() <= SCORE_EPS {
            // Tie goes to the hub; between two peers, fewer mates then id.
            b.0.is_hub
                .cmp(&a.0.is_hub)
                .then_with(|| a.1.mates.cmp(&b.1.mates))
                .then_with(|| a.0.id.cmp(b.0.id))
        } else {
            a.2.total_cmp(&b.2)
        }
    });

    let (win, _, win_score) = eligible[0];
    let reason = if eligible.len() == 1 {
        format!("on {}, only eligible host", win.name)
    } else if win.is_hub && (eligible[1].2 - win_score).abs() <= SCORE_EPS {
        format!("on {}, tied (hub)", win.name)
    } else {
        format!("on {}, least busy", win.name)
    };

    Ok(Pick {
        host_id: win.id.to_owned(),
        host_name: win.name.to_owned(),
        is_hub: win.is_hub,
        score: win_score,
        reason,
    })
}

/// Formats a human-readable error message when [`pick`] rejects all hosts.
pub fn no_eligible_message(rejected: &[(String, Ineligible)]) -> String {
    if rejected.is_empty() {
        return "no eligible host for auto placement".into();
    }
    let details: Vec<String> = rejected
        .iter()
        .map(|(name, why)| format!("{name}: {}", why.label()))
        .collect();
    format!(
        "no eligible host for auto placement ({})",
        details.join("; ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use ttyl_api::api::{HostAgent, HostMode, LOCAL_HOST};

    fn agent(
        id: &str,
        installed: bool,
        signed_in: Option<bool>,
        limit: Option<LimitStatus>,
    ) -> HostAgent {
        HostAgent {
            id: id.into(),
            label: id.into(),
            installed,
            signed_in,
            limit,
            limited_until: None,
        }
    }

    fn healthy(name: &str, mates: u32, max_mates: u32) -> HostView {
        HostView {
            name: name.into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            version: "0.1.0".into(),
            cpu_cores: 8,
            load_avg: Some([1.0, 1.0, 1.0]), // 12.5% CPU
            mem_free: Some(16 * 1024 * 1024 * 1024),
            mem_total: Some(32 * 1024 * 1024 * 1024),
            on_battery: Some(false),
            idle_secs: None,
            agents: vec![agent(
                "claude",
                true,
                Some(true),
                Some(LimitStatus::Allowed),
            )],
            mates,
            mates_working: 0,
            max_mates,
            mode: HostMode::Always,
            lending: true,
        }
    }

    fn hub<'a>(status: &'a HostView) -> Candidate<'a> {
        Candidate {
            id: LOCAL_HOST,
            name: &status.name,
            is_hub: true,
            online: true,
            status: Some(status),
        }
    }

    fn peer<'a>(id: &'a str, status: &'a HostView) -> Candidate<'a> {
        Candidate {
            id,
            name: &status.name,
            is_hub: false,
            online: true,
            status: Some(status),
        }
    }

    fn reach(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn picks_least_busy_peer() {
        let mac = healthy("Mac", 4, 8);
        let linux = healthy("linux-box", 1, 8);
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let p = pick(
            &[hub(&mac), peer("linux-box", &linux)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "linux-box");
        assert!(!p.is_hub);
        assert_eq!(p.reason, "on linux-box, least busy");
    }

    #[test]
    fn tie_goes_to_hub() {
        let mac = healthy("Mac", 2, 8); // 0.25
        let linux = healthy("linux-box", 1, 4); // 0.25
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        // Even when peer is listed first, hub wins the tie.
        let p = pick(
            &[peer("linux-box", &linux), hub(&mac)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, LOCAL_HOST);
        assert!(p.is_hub);
        assert_eq!(p.reason, "on Mac, tied (hub)");
    }

    #[test]
    fn skips_offline_and_missing_status() {
        let mac = healthy("Mac", 6, 8);
        let linux = healthy("linux-box", 0, 8);
        let hosts = reach(&[LOCAL_HOST, "linux-box", "mini"]);
        let cands = [
            hub(&mac),
            Candidate {
                id: "linux-box",
                name: "linux-box",
                is_hub: false,
                online: false,
                status: Some(&linux),
            },
            Candidate {
                id: "mini",
                name: "mini",
                is_hub: false,
                online: true,
                status: None,
            },
        ];
        assert_eq!(
            check_eligible(
                &cands[1],
                &Need {
                    agent: "claude",
                    reachable_hosts: &hosts
                }
            ),
            Err(Ineligible::Offline)
        );
        assert_eq!(
            check_eligible(
                &cands[2],
                &Need {
                    agent: "claude",
                    reachable_hosts: &hosts
                }
            ),
            Err(Ineligible::NoStatus)
        );
        let p = pick(
            &cands,
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, LOCAL_HOST);
        assert_eq!(p.reason, "on Mac, only eligible host");
    }

    #[test]
    fn skips_paused_and_manual_hosts() {
        let mac = healthy("Mac", 4, 8);
        let mut gaming = healthy("gaming-pc", 0, 8);
        gaming.mode = HostMode::WhenIdle;
        gaming.lending = false;
        let hosts = reach(&[LOCAL_HOST, "gaming-pc"]);
        let need = Need {
            agent: "claude",
            reachable_hosts: &hosts,
        };
        assert_eq!(
            check_eligible(&peer("gaming-pc", &gaming), &need),
            Err(Ineligible::Paused)
        );
        let p = pick(&[hub(&mac), peer("gaming-pc", &gaming)], &need).unwrap();
        assert_eq!(p.host_id, LOCAL_HOST);
    }

    #[test]
    fn skips_agent_missing_unsigned_or_limited() {
        let mac = healthy("Mac", 4, 8);
        let hosts = reach(&[LOCAL_HOST, "p1", "p2", "p3"]);
        let need = Need {
            agent: "claude",
            reachable_hosts: &hosts,
        };

        let mut p1 = healthy("p1", 0, 8);
        p1.agents[0].installed = false;
        assert_eq!(
            check_eligible(&peer("p1", &p1), &need),
            Err(Ineligible::AgentMissing)
        );

        let mut p2 = healthy("p2", 0, 8);
        p2.agents[0].signed_in = Some(false);
        assert_eq!(
            check_eligible(&peer("p2", &p2), &need),
            Err(Ineligible::AgentNotSignedIn)
        );

        let mut p3 = healthy("p3", 0, 8);
        p3.agents[0].limit = Some(LimitStatus::Limited);
        assert_eq!(
            check_eligible(&peer("p3", &p3), &need),
            Err(Ineligible::AgentLimited)
        );

        let picked = pick(
            &[hub(&mac), peer("p1", &p1), peer("p2", &p2), peer("p3", &p3)],
            &need,
        )
        .unwrap();
        assert_eq!(picked.host_id, LOCAL_HOST);
    }

    #[test]
    fn warning_limit_is_still_eligible() {
        let mac = healthy("Mac", 4, 8);
        let mut linux = healthy("linux-box", 0, 8);
        linux.agents[0].limit = Some(LimitStatus::Warning);
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let p = pick(
            &[hub(&mac), peer("linux-box", &linux)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "linux-box");
    }

    #[test]
    fn skips_unreachable_workspace_repo() {
        let mac = healthy("Mac", 4, 8);
        let linux = healthy("linux-box", 0, 8);
        // Plain folder workspace: only LOCAL_HOST is in WorkspaceView.hosts.
        let hosts = reach(&[LOCAL_HOST]);
        let need = Need {
            agent: "claude",
            reachable_hosts: &hosts,
        };
        assert_eq!(
            check_eligible(&peer("linux-box", &linux), &need),
            Err(Ineligible::RepoUnreachable)
        );
        let p = pick(&[hub(&mac), peer("linux-box", &linux)], &need).unwrap();
        assert_eq!(p.host_id, LOCAL_HOST);
        assert_eq!(p.reason, "on Mac, only eligible host");
    }

    #[test]
    fn skips_host_at_max_mates() {
        let mac = healthy("Mac", 8, 8);
        let linux = healthy("linux-box", 7, 8);
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let need = Need {
            agent: "claude",
            reachable_hosts: &hosts,
        };
        assert_eq!(
            check_eligible(&hub(&mac), &need),
            Err(Ineligible::AtCapacity)
        );
        let p = pick(&[hub(&mac), peer("linux-box", &linux)], &need).unwrap();
        assert_eq!(p.host_id, "linux-box");
    }

    #[test]
    fn cpu_penalty_above_70_percent() {
        let mut at_70 = healthy("at-70", 0, 8);
        at_70.cpu_cores = 10;
        at_70.load_avg = Some([7.0, 5.0, 5.0]); // exactly 70%: no penalty
        assert!((score(&at_70) - 0.0).abs() <= SCORE_EPS);

        let mut hot = healthy("hot", 0, 8);
        hot.cpu_cores = 10;
        hot.load_avg = Some([8.0, 5.0, 5.0]); // 80%: penalized
        assert!(score(&hot) > 0.25);

        let cool = healthy("cool", 2, 8); // 0.25 base, low CPU
        let hosts = reach(&[LOCAL_HOST, "cool"]);
        let p = pick(
            &[hub(&hot), peer("cool", &cool)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "cool");
        assert_eq!(p.reason, "on cool, least busy");
    }

    #[test]
    fn low_memory_penalty_triggers_by_bytes_or_ratio() {
        let mut low_bytes = healthy("low-bytes", 0, 8);
        low_bytes.mem_free = Some(1024 * 1024 * 1024); // 1 GiB (< 2 GiB)
        low_bytes.mem_total = Some(8 * 1024 * 1024 * 1024);
        assert!((score(&low_bytes) - LOW_MEM_PENALTY).abs() <= SCORE_EPS);

        let mut low_ratio = healthy("low-ratio", 0, 8);
        low_ratio.mem_free = Some(3 * 1024 * 1024 * 1024); // 3 GiB / 64 GiB = 4.7%
        low_ratio.mem_total = Some(64 * 1024 * 1024 * 1024);
        assert!((score(&low_ratio) - LOW_MEM_PENALTY).abs() <= SCORE_EPS);

        let roomy = healthy("roomy", 2, 8); // 0.25 < 0.50
        let hosts = reach(&[LOCAL_HOST, "roomy"]);
        let p = pick(
            &[hub(&low_bytes), peer("roomy", &roomy)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "roomy");
    }

    #[test]
    fn battery_penalty_prefers_plugged_in_host() {
        let mut laptop = healthy("MacBook", 0, 8);
        laptop.on_battery = Some(true);
        assert!((score(&laptop) - BATTERY_PENALTY).abs() <= SCORE_EPS);

        let server = healthy("linux-box", 3, 8); // 0.375 < 0.50
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let p = pick(
            &[hub(&laptop), peer("linux-box", &server)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "linux-box");
    }

    #[test]
    fn returns_all_reasons_when_no_host_is_eligible() {
        let mut mac = healthy("Mac", 8, 8);
        mac.agents[0].limit = Some(LimitStatus::Limited);
        let mut linux = healthy("linux-box", 0, 8);
        linux.lending = false;
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let err = pick(
            &[hub(&mac), peer("linux-box", &linux)],
            &Need {
                agent: "claude",
                reachable_hosts: &hosts,
            },
        )
        .unwrap_err();
        assert_eq!(
            err,
            vec![
                ("Mac".into(), Ineligible::AtCapacity),
                ("linux-box".into(), Ineligible::Paused),
            ]
        );
        let msg = no_eligible_message(&err);
        assert!(msg.contains("Mac: at max mates"));
        assert!(msg.contains("linux-box: paused for owner"));
    }

    #[test]
    fn picks_host_that_has_requested_agent() {
        let mac = healthy("Mac", 0, 8); // only claude
        let mut linux = healthy("linux-box", 2, 8);
        linux.agents.push(agent("codex", true, Some(true), None));
        let hosts = reach(&[LOCAL_HOST, "linux-box"]);
        let p = pick(
            &[hub(&mac), peer("linux-box", &linux)],
            &Need {
                agent: "codex",
                reachable_hosts: &hosts,
            },
        )
        .unwrap();
        assert_eq!(p.host_id, "linux-box");
        assert_eq!(p.reason, "on linux-box, only eligible host");
    }
}
