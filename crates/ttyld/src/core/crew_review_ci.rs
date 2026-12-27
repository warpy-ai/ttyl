//! Required CI keeps a review handoff parked on its implementation claim.
//! Only a green report can create the review task and finish the source claim.

use std::process::Command;
use std::sync::atomic::Ordering;
use std::time::Instant;

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use super::crew_queue::StageTarget;
use super::factory::{self, Handing};
use super::*;

const RECHECK_MS: i64 = 30_000;
const WAITING: &str = "waiting for required CI";
const UNREADABLE: &str = "unreadable";
const NOT_OPEN: &str = "not open";

#[derive(Debug, Deserialize, Serialize)]
struct Intent {
    handoff: Handing,
    target: StageTarget,
    needs: Vec<String>,
    prs: Vec<(String, u64)>,
    preferred_reviewer: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pull {
    head_ref_oid: String,
    base_ref_name: String,
    base_ref: BaseRef,
    state: String,
    is_draft: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BaseRef {
    branch_protection_rule: Option<Protection>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Protection {
    requires_status_checks: bool,
    required_status_check_contexts: Vec<String>,
}

#[derive(Deserialize)]
struct BranchRule {
    #[serde(rename = "type")]
    kind: String,
    parameters: Option<RuleParameters>,
}

#[derive(Deserialize)]
struct RuleParameters {
    required_status_checks: Option<Vec<RequiredCheck>>,
}

#[derive(Deserialize)]
struct RequiredCheck {
    context: String,
}

#[derive(Deserialize)]
struct PullResponse {
    data: PullData,
}

#[derive(Deserialize)]
struct PullData {
    repository: PullRepository,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PullRepository {
    pull_request: Pull,
}

#[derive(Debug, Serialize, Deserialize)]
struct Check {
    name: String,
    bucket: String,
    state: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct Report {
    repo: String,
    number: u64,
    head: Option<String>,
    status: String,
    checks: Vec<Check>,
}

impl Report {
    fn summary(&self) -> String {
        let head = self.head.as_deref().unwrap_or("unknown head");
        let checks = self
            .checks
            .iter()
            .map(|check| format!("{} {}", check.name, check.state))
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "{}#{} @ {head} {} {checks}",
            self.repo, self.number, self.status
        )
        .trim_end()
        .to_owned()
    }
}

fn github(gh: &Path, args: &[&str], deadline: Instant) -> (Option<i32>, String) {
    let timeout = crew_guard::budget(deadline);
    if timeout.is_zero() {
        return (None, String::new());
    }
    let mut command = Command::new(gh);
    command.args(args);
    crew_guard::run(command, timeout)
}

fn pull(gh: &Path, repo: &str, number: u64, deadline: Instant) -> Option<Pull> {
    let (owner, name) = repo.split_once('/')?;
    let (code, json) = github(
        gh,
        &[
            "api",
            "graphql",
            "-f",
            "query=query($owner: String!, $name: String!, $number: Int!) {
            repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                    headRefOid baseRefName state isDraft
                    baseRef { branchProtectionRule { requiresStatusChecks requiredStatusCheckContexts } }
                }
            }
        }",
            "-f",
            &format!("owner={owner}"),
            "-f",
            &format!("name={name}"),
            "-F",
            &format!("number={number}"),
        ],
        deadline,
    );
    if code != Some(0) {
        return None;
    }
    let response: PullResponse = serde_json::from_str(&json).ok()?;
    let pr = response.data.repository.pull_request;
    (matches!(pr.head_ref_oid.len(), 40 | 64)
        && pr.head_ref_oid.bytes().all(|c| c.is_ascii_hexdigit()))
    .then_some(pr)
}

fn required_contexts(gh: &Path, repo: &str, pr: &Pull, deadline: Instant) -> Option<Vec<String>> {
    // The branch rules endpoint returns effective repository and org rules.
    // Classic branch protection is read alongside the PR in GraphQL.
    let mut url = reqwest::Url::parse(&format!(
        "https://api.github.com/repos/{repo}/rules/branches"
    ))
    .ok()?;
    url.path_segments_mut().ok()?.push(&pr.base_ref_name);
    let (code, json) = github(gh, &["api", url.path()], deadline);
    if code != Some(0) {
        return None;
    }
    let rules: Vec<BranchRule> = serde_json::from_str(&json).ok()?;
    let mut contexts = pr
        .base_ref
        .branch_protection_rule
        .as_ref()
        .filter(|rule| rule.requires_status_checks)
        .map_or_else(Vec::new, |rule| rule.required_status_check_contexts.clone());
    for rule in rules
        .into_iter()
        .filter(|rule| rule.kind == "required_status_checks")
    {
        contexts.extend(
            rule.parameters?
                .required_status_checks?
                .into_iter()
                .map(|check| check.context),
        );
    }
    contexts.sort_unstable();
    contexts.dedup();
    Some(contexts)
}

fn report(gh: Option<&Path>, repo: &str, number: u64, deadline: Instant) -> Report {
    let mut report = Report {
        repo: repo.into(),
        number,
        head: None,
        status: UNREADABLE.into(),
        checks: vec![],
    };
    let Some(gh) = gh else {
        return report;
    };
    let Some(pr) = pull(gh, repo, number, deadline) else {
        return report;
    };
    report.head = Some(pr.head_ref_oid.clone());
    if pr.state != "OPEN" {
        report.status = NOT_OPEN.into();
        return report;
    }
    if pr.is_draft {
        report.status = "not ready for review".into();
        return report;
    }
    let Some(required) = required_contexts(gh, repo, &pr, deadline) else {
        return report;
    };
    if required.is_empty() {
        report.status = "no required checks configured".into();
        return report;
    }
    let (code, json) = github(
        gh,
        &[
            "pr",
            "checks",
            &number.to_string(),
            "--repo",
            repo,
            "--required",
            "--json",
            "name,bucket,state",
        ],
        deadline,
    );
    let mut checks: Vec<Check> = match code {
        Some(1) if json.starts_with("no required checks reported") => vec![],
        Some(0 | 1 | 8) => match serde_json::from_str(&json) {
            Ok(checks) => checks,
            Err(_) => return report,
        },
        _ => return report,
    };
    // gh looks at the PR's current head. Re-read it to catch a push that
    // happened while fetching the checks, before attaching them to a commit.
    if !pull(gh, repo, number, deadline).is_some_and(|p| {
        p.head_ref_oid == pr.head_ref_oid
            && p.base_ref_name == pr.base_ref_name
            && p.state == "OPEN"
            && !p.is_draft
    }) {
        return report;
    }
    for context in required {
        if !checks.iter().any(|check| check.name == context) {
            checks.push(Check {
                name: context,
                bucket: "pending".into(),
                state: "EXPECTED".into(),
            });
        }
    }
    checks.sort_by(|a, b| a.name.cmp(&b.name).then(a.state.cmp(&b.state)));
    report.status = if checks.is_empty() {
        "no required checks reported"
    } else if checks
        .iter()
        .all(|c| matches!(c.bucket.as_str(), "pass" | "skipping"))
    {
        "green"
    } else if checks
        .iter()
        .any(|c| matches!(c.bucket.as_str(), "fail" | "cancel"))
    {
        "failed"
    } else {
        WAITING
    }
    .into();
    report.checks = checks;
    report
}

pub(super) fn waiting(db: &Connection, claim_id: &str) -> bool {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM crew_review_ci WHERE claim_id = ?1 AND review_task IS NULL)",
        [claim_id],
        |row| row.get(0),
    )
    .unwrap_or(false)
}

/// Where the review handoff `mate_id` made for the claim it works on (on
/// `run`, when given) stands, while it waits for CI.
#[derive(Debug, PartialEq)]
pub(super) enum Parked {
    /// CI can still pass: the open claim becomes the review then.
    Waits,
    /// It won't go out as things are: why, for the mate.
    Stuck(String),
    /// Its pull requests are merged or closed: there is nothing to review.
    Over,
}

pub(super) fn parked(db: &Connection, mate_id: &str, run: Option<&str>) -> Option<Parked> {
    let (epoch, run, _) = crew_claims::held_on(db, mate_id, run)?;
    let report: String = db
        .query_row(
            "SELECT g.report FROM crew_claims c JOIN crew_review_ci g ON g.claim_id = c.id
             WHERE c.mate_id = ?1 AND c.run = ?2 AND c.epoch = ?3 AND c.state = 'claimed'
               AND g.review_task IS NULL",
            params![mate_id, run, epoch],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()?;
    // Empty until the first look at GitHub.
    let reports: Vec<Report> = serde_json::from_str(&report).unwrap_or_default();
    if !reports.is_empty() && reports.iter().all(|r| r.status == NOT_OPEN) {
        return Some(Parked::Over);
    }
    let stuck: Vec<String> = reports
        .iter()
        .filter(|r| !matches!(r.status.as_str(), "green" | WAITING | UNREADABLE))
        .map(Report::summary)
        .collect();
    Some(if stuck.is_empty() {
        Parked::Waits
    } else {
        Parked::Stuck(stuck.join("; "))
    })
}

/// Whether the gate of `claim_id` is open and nothing failed so far: CI is
/// what it waits on, not its mate.
pub(super) fn pending(db: &Connection, claim_id: &str) -> bool {
    let report: Option<String> = db
        .query_row(
            "SELECT report FROM crew_review_ci WHERE claim_id = ?1 AND review_task IS NULL",
            [claim_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    report.is_some_and(|report| {
        !serde_json::from_str::<Vec<Report>>(&report)
            .unwrap_or_default()
            .iter()
            .any(|report| report.status == "failed")
    })
}

fn gated_source(stage: &crew::Stage) -> bool {
    let implementation_lane = matches!(
        stage.name.as_str(),
        "app" | "ttyld" | "ios" | "channel" | "site"
    );
    stage.to.iter().any(|edge| {
        edge.stage == "review"
            && (implementation_lane
                || edge.guard.as_deref().is_some_and(|guard| {
                    crew_guard::parse(guard).contains(&crew_guard::Guard::CiGreen)
                }))
    })
}

fn source_stages<'a>(
    inner: &'a Inner,
    map: &'a crew::CrewMap,
    mate: &'a str,
    held_stage: Option<&'a str>,
) -> impl Iterator<Item = &'a crew::Stage> + 'a {
    map.stages.iter().filter(move |stage| {
        gated_source(stage)
            && match held_stage {
                Some(stage_name) if stage_name != crew_claims::DIRECT => stage.name == stage_name,
                _ => crew_queue::has_role(&inner.db, inner.live.get(mate), mate, &stage.role),
            }
    })
}

fn handoff_prs(task: &str, context: Option<&str>) -> Vec<(String, u64)> {
    let mut prs = Vec::new();
    for text in [Some(task), context].into_iter().flatten() {
        let links = super::prs::pr_urls(text);
        let short = text.split_whitespace().filter_map(|word| {
            factory::parse_pr(word.trim_matches(|c: char| "`*.,:;()[]<>".contains(c)))
        });
        for (repo, number) in links.into_iter().chain(short) {
            let pr = (repo.to_ascii_lowercase(), number);
            if !prs.contains(&pr) {
                prs.push(pr);
            }
        }
    }
    prs
}

struct Receipt {
    claim: String,
    review_task: Option<String>,
    report: String,
    intent: Intent,
}

impl Receipt {
    fn replay(
        &self,
        task: &str,
        context: Option<&str>,
        needs: &[String],
        prs: &[(String, u64)],
        can_correct: bool,
    ) -> Option<std::result::Result<String, String>> {
        let same_prs =
            self.intent.prs.len() == prs.len() && self.intent.prs.iter().all(|pr| prs.contains(pr));
        if !same_prs
            || self.intent.handoff.task != task
            || self.intent.handoff.context.as_deref() != context
            || self.intent.needs != needs
        {
            return if can_correct && self.review_task.is_none() {
                None
            } else {
                Some(Err(format!(
                    "Claim {} already has a different review handoff.",
                    self.claim
                )))
            };
        }
        let reply = match &self.review_task {
            Some(task) => format!("Required CI passed. Review task {task} already exists."),
            None => {
                let report = serde_json::from_str::<Vec<Report>>(&self.report).unwrap_or_default();
                let status = report
                    .iter()
                    .map(Report::summary)
                    .collect::<Vec<_>>()
                    .join("; ");
                format!("Claim {} stays in its implementation lane while ttyl checks required CI. {status}", self.claim)
                    .trim_end().to_owned()
            }
        };
        Some(Ok(reply))
    }
}

fn receipt(
    db: &Connection,
    from: &str,
    run: &str,
    epoch: Option<i64>,
) -> Result<Option<Receipt>, String> {
    let row: Option<(String, Option<String>, String, String)> = db
        .query_row(
            "SELECT c.claim_id, c.review_task, c.report, c.intent FROM crew_review_ci c
         JOIN crew_claims src ON src.id = c.claim_id
         WHERE src.mate_id = ?1 AND src.run = ?2 AND (?3 IS NULL OR src.epoch = ?3)
         ORDER BY src.epoch DESC LIMIT 1",
            params![from, run, epoch],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    row.map(|(claim, review_task, report, intent)| {
        Ok(Receipt {
            claim,
            review_task,
            report,
            intent: serde_json::from_str(&intent).map_err(|error| error.to_string())?,
        })
    })
    .transpose()
}

impl Core {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn submit_review_ci(
        &self,
        from: &str,
        conn: u64,
        to: &str,
        task: &str,
        context: Option<&str>,
        needs: &[String],
        epoch: Option<i64>,
        cwd: Option<&str>,
    ) -> Option<std::result::Result<String, String>> {
        let prs = handoff_prs(task, context);
        let task = truncate(task, factory::MAX_TASK_CHARS);
        let context = context.map(|text| truncate(text.trim(), factory::MAX_TASK_CHARS));
        let (target, preferred_reviewer, workspace, run, source_epoch, previous_at) = {
            let inner = self.lock();
            let sender = inner.live.get(from)?;
            let workspace = sessions::runs_in(&inner.db, &sender.rec);
            if !factory::crew_on(&inner.db, workspace) {
                return None;
            }
            let map = factory::crew_map(&inner.db, &inner.data_dir, workspace).map;
            let review = map.stage("review")?;
            let preferred_reviewer = if let Some(stage) = crew_queue::stage_target(&inner, from, to)
            {
                if stage.stage != review.name {
                    return None;
                }
                None
            } else {
                let name = to
                    .trim()
                    .trim_start_matches(['@', '#'])
                    .to_ascii_lowercase();
                let recipient = name
                    .parse::<u32>()
                    .ok()
                    .and_then(|number| inner.live.values().find(|live| live.rec.number == number))
                    .or_else(|| super::by_name(&inner, &name, Some(workspace)));
                let serves_review = recipient.map_or_else(
                    || name == review.role,
                    |live| crew_queue::has_role(&inner.db, Some(live), &live.rec.id, &review.role),
                );
                if !serves_review {
                    return None;
                }
                recipient.map(|live| live.rec.id.clone())
            };
            let held = crew_claims::held_on(&inner.db, from, None);
            let mut previous_at = None;
            if let Some(run) = factory::current_run(&inner, from) {
                match receipt(&inner.db, from, &run, held.as_ref().map(|h| h.0).or(epoch)) {
                    Ok(Some(receipt)) => {
                        if let Some(reply) =
                            receipt.replay(&task, context.as_deref(), needs, &prs, held.is_some())
                        {
                            return Some(reply);
                        }
                        previous_at = Some(receipt.intent.handoff.at);
                    }
                    Ok(None) => {}
                    Err(error) => return Some(Err(error)),
                }
            }
            source_stages(&inner, &map, from, held.as_ref().map(|h| h.2.as_str())).next()?;
            let Some((source_epoch, run, _)) = held else {
                return Some(Err(
                    "Take the implementation task before handing it to review.".into(),
                ));
            };
            (
                StageTarget {
                    stage: review.name.clone(),
                    role: review.role.clone(),
                },
                preferred_reviewer,
                workspace,
                run,
                source_epoch,
                previous_at,
            )
        };
        if prs.is_empty() {
            return Some(Err("Include the GitHub pull request URL for each implementation PR in the review handoff.".into()));
        }
        if let Err(error) = self.check_edge_guards(from, &target, cwd, true) {
            return Some(Err(error));
        }
        let inner = self.lock();
        let db = &inner.db;
        let sender = inner.live.get(from)?;
        if sender.channel.as_ref().map(|c| c.0) != Some(conn) {
            return Some(Err(
                "The worker changed while checking the handoff. Try again.".into(),
            ));
        }
        let current_at = match receipt(db, from, &run, Some(source_epoch)) {
            Ok(Some(receipt)) => {
                if let Some(reply) = receipt.replay(&task, context.as_deref(), needs, &prs, true) {
                    return Some(reply);
                }
                Some(receipt.intent.handoff.at)
            }
            Ok(None) => None,
            Err(error) => return Some(Err(error)),
        };
        if current_at != previous_at {
            return Some(Err(
                "The review handoff changed while checking the correction. Try again.".into(),
            ));
        }
        let source: rusqlite::Result<(String, Option<String>)> = db.query_row(
            "SELECT id, task_id FROM crew_claims WHERE mate_id = ?1 AND run = ?2 AND epoch = ?3
               AND workspace = ?4 AND state = 'claimed'",
            params![from, run, source_epoch, workspace],
            |row| Ok((row.get(0)?, row.get(1)?)),
        );
        let Ok((claim, source_task)) = source else {
            return Some(Err(
                "The source claim changed while checking the handoff.".into()
            ));
        };
        if needs.iter().any(|need| Some(need) == source_task.as_ref()) {
            return Some(Err(
                "A review handoff cannot need its own source task.".into()
            ));
        }
        if let Err(error) = crew_tasks::check_needs(db, workspace, needs) {
            return Some(Err(error));
        }
        let intent = Intent {
            handoff: Handing {
                from: from.into(),
                from_label: sender.label(),
                workspace,
                run: run.clone(),
                task,
                context,
                // Keep successive intents distinct even within one clock tick.
                at: now_ms().max(previous_at.map_or(0, |at| at + 1)),
            },
            target,
            needs: needs.to_vec(),
            prs,
            preferred_reviewer,
        };
        Some((|| {
            let json = serde_json::to_string(&intent).map_err(|error| error.to_string())?;
            db.execute(
                "INSERT INTO crew_review_ci (claim_id, intent, next_check) VALUES (?1, ?2, ?3)
                 ON CONFLICT(claim_id) DO UPDATE SET intent = excluded.intent, report = '',
                    next_check = excluded.next_check",
                params![claim, json, now_ms()],
            )
            .map_err(|error| error.to_string())?;
            crew_events::record_for(
                db,
                from,
                "required_ci_waiting",
                Some(&run),
                &format!("claim {claim} stays in implementation pending required CI"),
            );
            crew_waits::on_ci(db, &claim);
            let reply = format!(
                "Claim {claim} stays in its implementation lane. ttyl checks required CI \
                 automatically: once it passes, the review starts and your task closes by \
                 itself. End your turn; don't call `complete`."
            );
            if previous_at.is_some() {
                Ok(format!("Updated the review handoff. {reply}"))
            } else {
                Ok(reply)
            }
        })())
    }

    pub(super) fn tick_review_ci(&self, now: i64) {
        let job: Option<(String, String)> = {
            let inner = self.lock();
            inner
                .db
                .query_row(
                    "SELECT gate.claim_id, gate.intent FROM crew_review_ci gate
                 JOIN crew_claims src ON src.id = gate.claim_id
                 WHERE gate.review_task IS NULL AND src.state = 'claimed' AND gate.next_check <= ?1
                 ORDER BY gate.next_check, gate.rowid LIMIT 1",
                    [now],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .ok()
                .flatten()
        };
        let Some((claim, json)) = job else { return };
        let Some(core) = self.me.get().and_then(std::sync::Weak::upgrade) else {
            return;
        };
        if self.review_ci_polling.swap(true, Ordering::AcqRel) {
            return;
        }
        std::thread::spawn(move || {
            let gh = ttyl_setup::Env::current().find("gh");
            if let Err(error) = core.poll_review_ci(&claim, &json, gh.as_deref(), now) {
                tracing::warn!(%claim, %error, "required CI poll");
            }
            core.review_ci_polling.store(false, Ordering::Release);
        });
    }

    pub(super) fn poll_review_ci(
        &self,
        claim: &str,
        json: &str,
        gh: Option<&Path>,
        now: i64,
    ) -> Result<()> {
        let intent: Intent = serde_json::from_str(json).map_err(anyhow::Error::from)?;
        {
            let inner = self.lock();
            if inner.db.execute(
                "UPDATE crew_review_ci SET next_check = ?2 WHERE claim_id = ?1
                   AND review_task IS NULL AND next_check <= ?3
                   AND intent = ?4
                   AND EXISTS (SELECT 1 FROM crew_claims WHERE id = ?1 AND state = 'claimed')",
                params![claim, now + RECHECK_MS, now, json],
            )? == 0
            {
                return Ok(());
            }
        }
        let deadline = Instant::now() + crew_guard::TOTAL_TIMEOUT;
        let mut reports: Vec<Report> = intent
            .prs
            .iter()
            .map(|(repo, number)| report(gh, repo, *number, deadline))
            .collect();
        let mut inner = self.lock();
        let db = &inner.db;
        // A correction may have arrived while GitHub was responding.
        let prior: Option<String> = db
            .query_row(
                "SELECT report FROM crew_review_ci WHERE claim_id = ?1 AND intent = ?2
                   AND review_task IS NULL",
                params![claim, json],
                |row| row.get(0),
            )
            .optional()?;
        let Some(prior) = prior else { return Ok(()) };
        // A temporary API outage must not erase the last observed head.
        let prior = serde_json::from_str::<Vec<Report>>(&prior).unwrap_or_default();
        for (report, previous) in reports.iter_mut().zip(prior) {
            if report.head.is_none() {
                report.head = previous.head;
            }
        }
        let report_json = serde_json::to_string(&reports).map_err(anyhow::Error::from)?;
        let summary = reports
            .iter()
            .map(Report::summary)
            .collect::<Vec<_>>()
            .join("; ");
        let changed = db.execute(
            "UPDATE crew_review_ci SET report = ?2 WHERE claim_id = ?1 AND review_task IS NULL
               AND report <> ?2
               AND EXISTS (SELECT 1 FROM crew_claims WHERE id = ?1 AND state = 'claimed')",
            params![claim, report_json],
        )? != 0;
        if changed {
            let kind = if reports.iter().any(|report| report.status == "failed") {
                "required_ci_failed"
            } else {
                "required_ci_report"
            };
            crew_events::record(
                db,
                intent.handoff.workspace,
                kind,
                Some(&intent.handoff.from),
                Some(&intent.handoff.run),
                &format!("claim {claim}: {summary}"),
            );
        }
        if !reports.iter().all(|report| report.status == "green") {
            if changed && reports.iter().any(|report| report.status == "failed") {
                self.ci_failed(&mut inner, claim, &summary);
            }
            return Ok(());
        }
        if let Some((handoff, review)) = Self::release_review_ci(&inner, claim, intent, &summary)? {
            if factory::current_run(&inner, &handoff.from).as_deref() == Some(&handoff.run) {
                if let Err(error) = self.note_handoff_from(
                    &mut inner,
                    &handoff,
                    "Required CI passed; queued for review",
                    false,
                ) {
                    tracing::warn!(%review, %error, "could not post review handoff note");
                }
            }
            drop(inner);
            self.drain_queues();
        }
        Ok(())
    }

    fn release_review_ci(
        inner: &Inner,
        claim: &str,
        intent: Intent,
        summary: &str,
    ) -> Result<Option<(Handing, String)>> {
        let mut handoff = intent.handoff;
        let db = &inner.db;
        let ws = handoff.workspace;
        let run = &handoff.run;
        if !factory::crew_on(db, ws) {
            return Ok(None);
        }
        let map = factory::crew_map(db, &inner.data_dir, ws).map;
        let Some(target) = map.stage(&intent.target.stage) else {
            return Ok(None);
        };
        let source: Option<(String, Option<String>, Option<String>)> = db
            .query_row(
                "SELECT src.stage, src.session_id, src.task_id FROM crew_claims src JOIN crew_review_ci gate
               ON gate.claim_id = src.id
             WHERE src.id = ?1 AND src.state = 'claimed' AND gate.review_task IS NULL",
                [claim],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((stage, source_session, source_task)) = source else {
            return Ok(None);
        };
        let mut sources = source_stages(inner, &map, &handoff.from, Some(&stage)).peekable();
        if target.role != intent.target.role
            || sources.peek().is_none()
            || crew_queue::held(db, ws, &stage, run)
        {
            return Ok(None);
        }
        let needs_done = sources
            .flat_map(|stage| &stage.to)
            .filter(|edge| edge.stage == target.name)
            .filter_map(|edge| edge.guard.as_deref())
            .any(|guard| crew_guard::parse(guard).contains(&crew_guard::Guard::NeedsDone));
        if needs_done && crew_guard::needs_done(db, run, source_task.as_deref()).is_err() {
            return Ok(None);
        }
        let (priority, previous_reviewer) = crew_queue::classify(inner, run, &target.role);
        let prefer = intent.preferred_reviewer.or(previous_reviewer);
        let review = new_id("t");
        let tx = db.unchecked_transaction()?;
        sessions::note_run(&tx, run, ws, &handoff.task, handoff.at)?;
        if source_session.is_some()
            && source_session == wrap_up::current_session(&tx, &handoff.from)?
        {
            sessions::hand_over(&tx, &handoff.from, run, false)?;
        }
        if !crew_claims::complete(
            &tx,
            &handoff.from,
            Some(run),
            crew_tasks::Outcome::Done,
            "handed off",
        ) {
            return Err(CoreError::Conflict(
                "The source claim changed before review.".into(),
            ));
        }
        // Persist the reviewed head in the payload as well as the CI receipt.
        let context = handoff.context.get_or_insert_with(String::new);
        context.push_str(&format!("\n\nRequired CI: {summary}"));
        crew_tasks::create(
            &tx,
            &review,
            &handoff,
            &target.name,
            &target.role,
            &intent.needs,
            "waiting",
            None,
        );
        crew_tasks::raise_needed(&tx, &intent.needs);
        match crew_tasks::deps(&tx, &intent.needs) {
            crew_tasks::Deps::Ready => {
                crew_tasks::set_state(&tx, &review, "ready");
                if !crew_tasks::enqueue(&tx, &review, priority, None) {
                    return Err(CoreError::Conflict(
                        "Could not enqueue the review task.".into(),
                    ));
                }
                if let Some(prefer) = prefer {
                    tx.execute(
                        "UPDATE crew_queue SET prefer_id = ?2, prefer_until = ?3 WHERE task_id = ?1",
                        params![review, prefer, now_ms() + crew_queue::AFFINITY_MS],
                    )?;
                }
            }
            _ => crew_tasks::settle(&tx, ws),
        }
        tx.execute(
            "UPDATE crew_review_ci SET review_task = ?2 WHERE claim_id = ?1",
            params![claim, review],
        )?;
        let created: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM crew_tasks WHERE id = ?1)",
            [&review],
            |row| row.get(0),
        )?;
        if !created {
            return Err(CoreError::Conflict(
                "Could not create the review task.".into(),
            ));
        }
        crew_events::record(
            &tx,
            ws,
            "handoff",
            Some(&handoff.from),
            Some(run),
            &format!("to stage review, queued: task {review} from claim {claim}. {summary}"),
        );
        tx.commit()?;
        Ok(Some((handoff, review)))
    }
}
