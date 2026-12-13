//! The evals score store.

use super::*;

fn score(subject: &str, n: u8, mate: Option<&str>) -> ttyl_api::api::CrewScore {
    ttyl_api::api::CrewScore {
        subject: subject.into(),
        score: n,
        mate_id: mate.map(Into::into),
        reason: "why".into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn a_regrade_replaces_and_the_mean_covers_all() {
    let f = fixture();
    f.core
        .put_crew_score(1, score("pr:1", 2, Some("eng")))
        .unwrap();
    f.core
        .put_crew_score(1, score("pr:2", 4, Some("pm")))
        .unwrap();
    f.core
        .put_crew_score(1, score("pr:1", 4, Some("eng")))
        .unwrap();
    f.core.put_crew_score(2, score("pr:1", 1, None)).unwrap();

    let all = f.core.crew_scores(1, None, 100).unwrap();
    assert_eq!(all.scores.len(), 2);
    assert_eq!(all.mean, Some(4.0));
    assert!(all.scores.iter().all(|s| s.scorer == "evals"));

    let eng = f.core.crew_scores(1, Some("eng"), 100).unwrap();
    assert_eq!(eng.scores.len(), 1);
    assert_eq!(eng.scores[0].subject, "pr:1");

    let one = f.core.crew_scores(1, None, 1).unwrap();
    assert_eq!(one.scores.len(), 1);
    assert_eq!(one.mean, Some(4.0), "the mean is not cut by the limit");
    assert_eq!(f.core.crew_scores(3, None, 10).unwrap().mean, None);
}

#[tokio::test]
async fn out_of_range_scores_and_empty_subjects_are_refused() {
    let f = fixture();
    assert!(f.core.put_crew_score(1, score("pr:1", 0, None)).is_err());
    assert!(f.core.put_crew_score(1, score("pr:1", 6, None)).is_err());
    assert!(f.core.put_crew_score(1, score("  ", 3, None)).is_err());
    assert!(f.core.crew_scores(1, None, 10).unwrap().scores.is_empty());
}
