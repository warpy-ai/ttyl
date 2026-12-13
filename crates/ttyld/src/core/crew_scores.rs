//! The evals score store: a 1 to 5 grade and a reason per (workspace,
//! subject, scorer), so the Crew Feed can show what the evals mate thought
//! of each piece of work. The evals mate writes; nothing here is gated on
//! `crew`, and a new grade of the same subject by the same scorer replaces
//! the old one.

use rusqlite::params;
use ttyl_api::api::{CrewScore, CrewScores};

use super::{now_ms, truncate, Core, CoreError, Result};

/// Longest page one read returns.
const MAX_PAGE: u32 = 500;
const MAX_SUBJECT: usize = 120;
const MAX_REASON: usize = 500;
const DEFAULT_SCORER: &str = "evals";

impl Core {
    /// Stores one score in workspace `n`.
    pub fn put_crew_score(&self, n: u32, s: CrewScore) -> Result<()> {
        if !(1..=5).contains(&s.score) {
            return Err(CoreError::BadRequest("score is 1 to 5".into()));
        }
        let subject = s.subject.trim();
        if subject.is_empty() {
            return Err(CoreError::BadRequest("subject is empty".into()));
        }
        let scorer = match s.scorer.trim() {
            "" => DEFAULT_SCORER,
            t => t,
        };
        let mate = s
            .mate_id
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty());
        let inner = self.lock();
        inner.db.execute(
            "INSERT INTO crew_scores (workspace, subject, scorer, mate_id, score, reason, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(workspace, subject, scorer) DO UPDATE SET
               mate_id = excluded.mate_id, score = excluded.score,
               reason = excluded.reason, at = excluded.at",
            params![
                n,
                truncate(subject, MAX_SUBJECT),
                truncate(scorer, 40),
                mate,
                s.score,
                truncate(s.reason.trim(), MAX_REASON),
                now_ms()
            ],
        )?;
        Ok(())
    }

    /// Scores of workspace `n`, newest first, at most `limit`; `mate` keeps
    /// one mate's. `mean` covers every match, not just the page.
    pub fn crew_scores(&self, n: u32, mate: Option<&str>, limit: u32) -> Result<CrewScores> {
        let inner = self.lock();
        let db = &inner.db;
        let scores = db
            .prepare(
                "SELECT subject, scorer, mate_id, score, reason, at FROM crew_scores
                 WHERE workspace = ?1 AND (?2 IS NULL OR mate_id = ?2)
                 ORDER BY at DESC, subject LIMIT ?3",
            )?
            .query_map(params![n, mate, i64::from(limit.clamp(1, MAX_PAGE))], |r| {
                Ok(CrewScore {
                    subject: r.get(0)?,
                    scorer: r.get(1)?,
                    mate_id: r.get(2)?,
                    score: r.get(3)?,
                    reason: r.get(4)?,
                    at: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mean = db.query_row(
            "SELECT AVG(score) FROM crew_scores
             WHERE workspace = ?1 AND (?2 IS NULL OR mate_id = ?2)",
            params![n, mate],
            |r| r.get(0),
        )?;
        Ok(CrewScores {
            workspace: n,
            scores,
            mean,
        })
    }
}
