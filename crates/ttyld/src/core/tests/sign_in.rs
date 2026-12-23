//! An agent that is signed out: the chat offers its sign-in, which runs in
//! a terminal of the mate's (`Core::open_login`).

use super::*;
use ttyl_api::api::{OpenTerm, PatchProfile, ProfileMode, TermView};

/// A Mac with one agent, Claude Code, signed out. Its `auth login` waits for
/// Enter, says what it was run as, and signs in when told "ok".
async fn signed_out() -> Fixture {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let claude = bin.join("claude");
    let is_in = dir.path().join("signed-in");
    let ran = dir.path().join("ran");
    std::fs::write(
        &claude,
        format!(
            r#"#!/bin/sh
case "$*" in
  "auth status") if [ -f '{0}' ]; then echo '{{"loggedIn":true,"email":"a"}}'; else echo '{{"loggedIn":false}}'; fi ;;
  "auth login") echo "$*" >> '{1}'; read -r code; [ "$code" = ok ] || exit 1; : > '{0}' ;;
  *) read -r line; echo '{{"type":"control_response","response":{{"request_id":"ttyl","response":{{"models":[{{"value":"sonnet","displayName":"Sonnet","description":""}}]}}}}}}' ;;
esac
"#,
            is_in.display(),
            ran.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
    let data_dir = dir.path().join("data");
    std::fs::create_dir_all(&data_dir).unwrap();
    let catalog = crate::agents::Catalog::new(
        &data_dir,
        vec![bin],
        claude.to_string_lossy().into_owned(),
        true,
        Vec::new(),
    );
    let core = Core::new_with_agents(
        Config {
            data_dir,
            profiles_dir: dir.path().join("profiles"),
            memory_dir: dir.path().join("memory"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(crate::engine::ManualEngine),
        crate::db::open_memory().unwrap(),
        catalog,
    )
    .unwrap();
    core.set_hub_url("ws://127.0.0.1:1/channel".into()).unwrap();
    core.set_secrets(Arc::new(crate::secrets::MemoryStore::default()));
    Fixture { core, _dir: dir }
}

/// Ticks until `done`, for at most 20 s.
async fn until(f: &Fixture, what: &str, done: impl Fn() -> bool) {
    for _ in 0..400 {
        f.core.tick();
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("never: {what}");
}

fn login() -> OpenTerm {
    OpenTerm {
        kind: Some("login".into()),
        ..Default::default()
    }
}

fn mate(f: &Fixture) -> String {
    f.core.create(CreateMate::default()).unwrap().id
}

fn sign_in(f: &Fixture, id: &str) -> Option<String> {
    f.core.get(id).unwrap().sign_in
}

fn exited(f: &Fixture, t: &TermView) -> Option<i32> {
    f.core.list_terms(&t.mate_id).unwrap()[0].exited
}

#[tokio::test]
async fn a_failed_turn_offers_the_sign_in_and_finishing_it_sends_what_waited() {
    let f = signed_out().await;
    let id = mate(&f);
    let (conn, mut rx) = connect(&f.core, &id);
    f.core.send(to(&[&id], "first")).unwrap();
    let msg_id = events(&mut rx)[0].1.msg_id.clone();
    f.core.channel_frame(
        &id,
        conn,
        ChannelFrame::ModelDispatch {
            req: 1,
            msg_id: msg_id.clone(),
            waiting: vec![],
        },
    );
    assert_eq!(sign_in(&f, &id), None);
    let ack = f
        .core
        .channel_frame(&id, conn, ChannelFrame::SignedOut { req: 2, msg_id });
    assert!(
        matches!(ack, Some(DaemonFrame::Ack { ok: true, .. })),
        "{ack:?}"
    );
    assert_eq!(sign_in(&f, &id).as_deref(), Some("claude auth login"));

    // Asked again, Claude Code says it is signed out: the next message waits.
    until(&f, "asked", || f.core.agents().model_access(None).is_some()).await;
    f.core.send(to(&[&id], "second")).unwrap();
    assert!(events(&mut rx).is_empty());

    // The client can't choose what runs, and asking twice opens one.
    let t = f
        .core
        .open_term(
            &id,
            &OpenTerm {
                command: Some("touch pwned".into()),
                title: Some("x".into()),
                ..login()
            },
            "owner",
        )
        .unwrap();
    assert_eq!(
        (t.kind.as_str(), t.title.as_str()),
        ("login", "claude auth login")
    );
    assert_eq!(f.core.open_term(&id, &login(), "owner").unwrap().id, t.id);

    // One that fails stays up to be read, and the card stays.
    f.core.terms.get(&t.id).unwrap().write(b"no\n").unwrap();
    until(&f, "failed", || exited(&f, &t) == Some(1)).await;
    assert!(sign_in(&f, &id).is_some());
    assert!(events(&mut rx).is_empty());

    let again = f.core.open_term(&id, &login(), "owner").unwrap();
    assert_ne!(again.id, t.id);
    f.core.terms.get(&again.id).unwrap().write(b"ok\n").unwrap();
    until(&f, "signed in", || sign_in(&f, &id).is_none()).await;
    until(&f, "closed", || f.core.list_terms(&id).unwrap().is_empty()).await;
    let ran = std::fs::read_to_string(f._dir.path().join("ran")).unwrap();
    assert_eq!(ran, "auth login\nauth login\n");
    let sent: Vec<_> = events(&mut rx).into_iter().map(|(text, _)| text).collect();
    assert_eq!(sent, ["second"]);
}

#[tokio::test]
async fn only_the_owner_signs_in_and_never_for_a_profile_with_its_own_key() {
    let f = signed_out().await;
    let id = mate(&f);
    assert!(matches!(
        f.core.open_term(&id, &login(), "mate"),
        Err(CoreError::BadRequest(_))
    ));

    f.core
        .patch_profile(
            "default",
            PatchProfile {
                mode: Some(ProfileMode::ApiKey),
            },
        )
        .unwrap();
    assert!(matches!(
        f.core.open_term(&id, &login(), "owner"),
        Err(CoreError::BadRequest(_))
    ));
    f.core.agents().refresh();
    until(&f, "asked", || f.core.agents().model_access(None).is_some()).await;
    f.core.tick();
    assert_eq!(sign_in(&f, &id), None);
    assert!(!f._dir.path().join("ran").exists());
}
