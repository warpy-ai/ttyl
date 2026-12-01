//! A page's grants, the state it keeps and its message to the mate
//! (core/grants.rs).

use super::*;
use serde_json::json;
use ttyl_api::api::{ArtifactGrant, MAX_ARTIFACT_STATE_BYTES};

fn page(core: &Core, mate: &str) -> String {
    core.publish_artifact(
        mate,
        Path::new("/work/checklist.html"),
        b"<p>eggs</p>",
        None,
    )
    .unwrap()
    .0
}

fn refused<T: std::fmt::Debug>(r: Result<T>) -> bool {
    matches!(r, Err(CoreError::Conflict(_)))
}

fn object(state: serde_json::Map<String, serde_json::Value>) -> serde_json::Value {
    serde_json::Value::Object(state)
}

#[tokio::test]
async fn a_page_may_do_nothing_until_the_owner_allows_it() {
    let f = fixture();
    let a = new(&f.core);
    let id = page(&f.core, &a.id);
    assert_eq!(f.core.artifact(&id).unwrap().grants, vec![]);
    assert!(refused(f.core.artifact_state(&id)));
    assert!(refused(f.core.set_artifact_state(&id, "k", json!(1))));
    assert!(refused(f.core.page_message(&id, "hi")));

    let v = f.core.grant_artifact(&id, ArtifactGrant::State).unwrap();
    assert_eq!(v.grants, vec![ArtifactGrant::State]);
    let v = f.core.grant_artifact(&id, ArtifactGrant::Message).unwrap();
    assert_eq!(v.grants, vec![ArtifactGrant::Message, ArtifactGrant::State]);
    // Allowing it again changes nothing.
    let v = f.core.grant_artifact(&id, ArtifactGrant::Message).unwrap();
    assert_eq!(v.grants, vec![ArtifactGrant::Message, ArtifactGrant::State]);
    assert_eq!(f.core.artifacts(None, None).unwrap()[0].grants, v.grants);

    let v = f.core.revoke_artifact(&id, ArtifactGrant::Message).unwrap();
    assert_eq!(v.grants, vec![ArtifactGrant::State]);
    assert!(refused(f.core.page_message(&id, "hi")));
    // Taking back what it doesn't hold is fine too.
    f.core.revoke_artifact(&id, ArtifactGrant::Message).unwrap();
}

#[tokio::test]
async fn only_a_page_can_be_allowed_to_talk_back() {
    let f = fixture();
    let a = new(&f.core);
    let (doc, _) = f
        .core
        .publish_artifact(&a.id, Path::new("/work/plan.md"), b"# plan", None)
        .unwrap();
    assert!(matches!(
        f.core.grant_artifact(&doc, ArtifactGrant::Message),
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        f.core.grant_artifact("a_nope", ArtifactGrant::State),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        f.core.revoke_artifact("a_nope", ArtifactGrant::State),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        f.core.page_message("a_nope", "hi"),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn a_page_keeps_up_to_64_kb_and_forgets_it_when_revoked() {
    let f = fixture();
    let a = new(&f.core);
    let id = page(&f.core, &a.id);
    f.core.grant_artifact(&id, ArtifactGrant::State).unwrap();
    assert_eq!(object(f.core.artifact_state(&id).unwrap()), json!({}));

    f.core
        .set_artifact_state(&id, "ticks", json!([1, 3]))
        .unwrap();
    let all = f
        .core
        .set_artifact_state(&id, "note", json!("eggs"))
        .unwrap();
    assert_eq!(object(all), json!({"ticks": [1, 3], "note": "eggs"}));
    f.core.set_artifact_state(&id, "note", json!(null)).unwrap();
    assert_eq!(
        object(f.core.artifact_state(&id).unwrap()),
        json!({"ticks": [1, 3]})
    );

    // Exactly the limit fits; one byte more changes nothing.
    let room = MAX_ARTIFACT_STATE_BYTES - r#"{"big":"","ticks":[1,3]}"#.len();
    f.core
        .set_artifact_state(&id, "big", json!("x".repeat(room)))
        .unwrap();
    assert!(matches!(
        f.core
            .set_artifact_state(&id, "big", json!("x".repeat(room + 1))),
        Err(CoreError::BadRequest(_))
    ));
    assert_eq!(
        f.core.artifact_state(&id).unwrap()["big"],
        json!("x".repeat(room))
    );
    assert!(matches!(
        f.core.set_artifact_state(&id, "", json!(1)),
        Err(CoreError::BadRequest(_))
    ));

    f.core.revoke_artifact(&id, ArtifactGrant::State).unwrap();
    assert!(refused(f.core.artifact_state(&id)));
    f.core.grant_artifact(&id, ArtifactGrant::State).unwrap();
    assert_eq!(object(f.core.artifact_state(&id).unwrap()), json!({}));
}

#[tokio::test]
async fn the_mate_gets_the_page_message_as_from_the_page() {
    let f = fixture();
    let a = new(&f.core);
    let (_conn, mut rx) = connect(&f.core, &a.id);
    let id = page(&f.core, &a.id);
    f.core.grant_artifact(&id, ArtifactGrant::Message).unwrap();
    assert!(matches!(
        f.core.page_message(&id, "   "),
        Err(CoreError::BadRequest(_))
    ));

    let msg = f.core.page_message(&id, " 3 eggs, no milk ").unwrap();
    let got = events(&mut rx);
    assert_eq!(got.len(), 1);
    let (content, meta) = &got[0];
    assert_eq!(content, "3 eggs, no milk");
    assert_eq!(meta.msg_id, msg.id);
    // Tagged as from the page, never as the owner's own words.
    assert_eq!(meta.sender, "mate");
    assert_eq!(meta.kind, EventKind::Handoff);
    assert_eq!(meta.from.as_deref(), Some("page checklist.html v1"));

    let shown = f.core.messages(&a.id, None, 50).unwrap();
    let shown = shown.iter().find(|m| m.id == msg.id).unwrap();
    assert_eq!(shown.role, Role::User);
    assert_eq!(shown.text, "3 eggs, no milk");
    assert_eq!(shown.from.as_deref(), Some("page checklist.html v1"));
    let artifact = shown.artifact.as_ref().unwrap();
    assert_eq!((artifact.id.as_str(), artifact.version), (id.as_str(), 1));
    assert_eq!(shown.session, f.core.get(&a.id).unwrap().session);
}

#[tokio::test]
async fn a_page_message_goes_to_the_session_that_made_the_page() {
    let f = fixture();
    let a = new(&f.core);
    let id = page(&f.core, &a.id);
    let made_in = f.core.get(&a.id).unwrap().session;
    f.core.grant_artifact(&id, ArtifactGrant::Message).unwrap();
    // The owner clears the session; the page is still open on the Mac.
    let cleared_to = Some(f.core.switch_session(&a.id, None).unwrap().id);
    assert_ne!(cleared_to, made_in);

    let msg = f.core.page_message(&id, "form answers").unwrap();
    assert_eq!(msg.session, made_in);
    let stored = f
        .core
        .messages(&a.id, None, 50)
        .unwrap()
        .into_iter()
        .find(|m| m.id == msg.id)
        .unwrap();
    assert_eq!(stored.session, made_in);
    // The mate, idle, goes back to that session for it.
    assert_eq!(f.core.get(&a.id).unwrap().session, made_in);
}

#[tokio::test]
async fn an_archived_mates_page_cannot_message_it() {
    let f = fixture();
    let a = new(&f.core);
    let id = page(&f.core, &a.id);
    f.core.grant_artifact(&id, ArtifactGrant::Message).unwrap();
    f.core.archive(&a.id).unwrap();
    assert!(refused(f.core.page_message(&id, "hi")));
}

#[tokio::test]
async fn deleting_an_artifact_drops_its_grants_and_state() {
    let f = fixture();
    let a = new(&f.core);
    let id = page(&f.core, &a.id);
    f.core.grant_artifact(&id, ArtifactGrant::State).unwrap();
    f.core.set_artifact_state(&id, "ticks", json!([1])).unwrap();
    f.core.delete_artifact(&id).unwrap();
    let inner = f.core.lock();
    for t in ["artifact_grants", "artifact_state"] {
        let n: i64 = inner
            .db
            .query_row(&format!("SELECT COUNT(*) FROM {t}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 0, "{t}");
    }
}
