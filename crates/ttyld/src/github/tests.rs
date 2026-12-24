use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

use axum::extract::{Form, Path as UrlPath};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::json;

use super::*;
use crate::secrets::MemoryStore;

/// A pretend github.com and api.github.com on one port.
async fn fake_github(deny: bool) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let polls = Arc::new(AtomicU32::new(0));
    let authed = |h: &HeaderMap| {
        h.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer user-token")
    };
    let app = Router::new()
        .route(
            "/login/device/code",
            post(|Form(f): Form<HashMap<String, String>>| async move {
                assert_eq!(f.get("client_id").map(String::as_str), Some("Iv1.test"));
                Json(json!({
                    "device_code": "dev-1",
                    "user_code": "ABCD-1234",
                    "verification_uri": "https://github.com/login/device",
                    "expires_in": 900,
                    "interval": 1
                }))
            }),
        )
        .route(
            "/login/oauth/access_token",
            post(move |Form(f): Form<HashMap<String, String>>| {
                let polls = Arc::clone(&polls);
                async move {
                    assert_eq!(f.get("device_code").map(String::as_str), Some("dev-1"));
                    if deny {
                        return Json(json!({ "error": "access_denied" }));
                    }
                    // Pending once, then yes.
                    if polls.fetch_add(1, Ordering::SeqCst) == 0 {
                        return Json(json!({ "error": "authorization_pending" }));
                    }
                    Json(json!({ "access_token": "user-token", "token_type": "bearer" }))
                }
            }),
        )
        .route(
            "/user",
            get(move |h: HeaderMap| async move {
                if !authed(&h) {
                    return Err(StatusCode::UNAUTHORIZED);
                }
                Ok(Json(json!({ "login": "lucas", "avatar_url": "https://a/x.png" })))
            }),
        )
        .route(
            "/user/installations",
            get(move |h: HeaderMap| async move {
                if !authed(&h) {
                    return Err(StatusCode::UNAUTHORIZED);
                }
                Ok(Json(json!({ "installations": [{ "id": 1, "app_slug": "ttyl-real" }, { "id": 2 }] })))
            }),
        )
        .route(
            "/user/installations/{id}/repositories",
            get(move |h: HeaderMap, UrlPath(id): UrlPath<u32>| async move {
                if !authed(&h) {
                    return Err(StatusCode::UNAUTHORIZED);
                }
                let repos = if id == 1 {
                    json!([
                        { "full_name": "warpy-ai/old", "private": false, "pushed_at": "2025-01-01T00:00:00Z" },
                        { "full_name": "warpy-ai/ttyl", "private": true, "description": "ttyl", "pushed_at": "2026-11-25T00:00:00Z" }
                    ])
                } else {
                    // The same repository through another installation.
                    json!([{ "full_name": "warpy-ai/ttyl", "private": true }])
                };
                Ok(Json(json!({ "repositories": repos })))
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

fn github(
    base: &str,
    client_id: Option<&str>,
    root: &Path,
) -> (Arc<Github>, broadcast::Receiver<StreamEvent>) {
    let (tx, rx) = broadcast::channel(64);
    let gh = Github::new(
        GithubConfig {
            client_id: client_id.map(str::to_owned),
            app_slug: Some("ttyl-app".into()),
            web: base.into(),
            api: base.into(),
            clone_base: root.join("remote").display().to_string(),
            clone_root: root.join("repos"),
            checkouts_root: root.join("checkouts"),
        },
        Arc::new(MemoryStore::default()),
        tx,
    );
    (gh, rx)
}

async fn next_github(rx: &mut broadcast::Receiver<StreamEvent>) -> GithubView {
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .expect("an event")
            .unwrap();
        if let StreamEvent::Github { github } = ev {
            return github;
        }
    }
}

#[tokio::test]
async fn device_sign_in_lists_repositories_and_signs_out() {
    let base = fake_github(false).await;
    let tmp = tempfile::tempdir().unwrap();
    let (gh, mut rx) = github(&base, Some("Iv1.test"), tmp.path());

    let v = gh.view();
    assert!(v.available && !v.signed_in);
    assert_eq!(
        v.install_url.as_deref(),
        Some(format!("{base}/apps/ttyl-app/installations/new").as_str())
    );
    assert!(
        gh.repos().await.is_err(),
        "no repositories before signing in"
    );

    let started = gh.login().await.unwrap();
    assert_eq!(started.pending.unwrap().user_code, "ABCD-1234");
    assert!(next_github(&mut rx).await.pending.is_some());
    let done = next_github(&mut rx).await;
    assert!(done.signed_in, "{done:?}");
    assert_eq!(done.login.as_deref(), Some("lucas"));
    assert!(done.pending.is_none() && done.error.is_none());

    let repos = gh.repos().await.unwrap();
    let names: Vec<_> = repos.iter().map(|r| r.full_name.as_str()).collect();
    assert_eq!(names, ["warpy-ai/ttyl", "warpy-ai/old"]);
    assert!(repos[0].private);
    // The slug GitHub reports wins over the built-in one.
    assert_eq!(
        gh.view().install_url.as_deref(),
        Some(format!("{base}/apps/ttyl-real/installations/new").as_str())
    );

    let out = gh.logout().unwrap();
    assert!(!out.signed_in && out.login.is_none());
}

#[tokio::test]
async fn a_denied_sign_in_says_so() {
    let base = fake_github(true).await;
    let tmp = tempfile::tempdir().unwrap();
    let (gh, mut rx) = github(&base, Some("Iv1.test"), tmp.path());
    gh.login().await.unwrap();
    let _ = next_github(&mut rx).await;
    let v = next_github(&mut rx).await;
    assert!(!v.signed_in && v.pending.is_none());
    assert!(v.error.unwrap().contains("cancelled"));
}

#[tokio::test]
async fn without_a_client_id_sign_in_is_unavailable() {
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github("http://127.0.0.1:9", None, tmp.path());
    assert!(!gh.view().available);
    assert!(matches!(gh.login().await, Err(CoreError::NotFound(_))));
}

#[tokio::test]
async fn an_expired_token_without_refresh_signs_out() {
    let tmp = tempfile::tempdir().unwrap();
    let (gh, mut rx) = github("http://127.0.0.1:9", Some("Iv1.test"), tmp.path());
    let saved = Saved {
        access_token: "old".into(),
        refresh_token: None,
        expires_at: Some(now_ms() - 1),
        login: "lucas".into(),
        avatar_url: None,
    };
    gh.store
        .set(ACCOUNT, &serde_json::to_string(&saved).unwrap())
        .unwrap();
    assert!(gh.view().signed_in);
    assert!(matches!(gh.repos().await, Err(CoreError::Conflict(_))));
    let v = next_github(&mut rx).await;
    assert!(!v.signed_in && v.error.unwrap().contains("expired"));
}

fn git(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", "t")
        .env("GIT_AUTHOR_EMAIL", "t@t")
        .env("GIT_COMMITTER_NAME", "t")
        .env("GIT_COMMITTER_EMAIL", "t@t")
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}

#[tokio::test]
async fn clones_once_and_reuses_the_checkout() {
    let tmp = tempfile::tempdir().unwrap();
    // A "remote" at <clone_base>/acme/app.git.
    let work = tmp.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q"]);
    std::fs::write(work.join("README.md"), "hi").unwrap();
    git(&work, &["add", "."]);
    git(&work, &["commit", "-qm", "first"]);
    let remote = tmp.path().join("remote/acme");
    std::fs::create_dir_all(&remote).unwrap();
    git(
        tmp.path(),
        &["clone", "-q", "--bare", "work", "remote/acme/app.git"],
    );

    let (gh, _rx) = github("http://127.0.0.1:9", Some("Iv1.test"), tmp.path());
    let saved = Saved {
        access_token: "user-token".into(),
        refresh_token: None,
        expires_at: None,
        login: "lucas".into(),
        avatar_url: None,
    };
    gh.store
        .set(ACCOUNT, &serde_json::to_string(&saved).unwrap())
        .unwrap();

    // The default place.
    let a = gh.clone_repo("acme/app", None, None).await.unwrap();
    assert!(a.cloned);
    assert_eq!(PathBuf::from(&a.path), tmp.path().join("repos/acme/app"));
    assert!(tmp.path().join("repos/acme/app/README.md").exists());
    // The token never lands in the clone's config.
    let config = std::fs::read_to_string(tmp.path().join("repos/acme/app/.git/config")).unwrap();
    assert!(!config.contains("extraheader") && !config.contains("user-token"));

    // Again: the checkout is reused.
    let b = gh.clone_repo("acme/app", None, None).await.unwrap();
    assert!(!b.cloned);

    // Into a workspace folder.
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let c = gh
        .clone_repo("acme/app", Some(ws.to_str().unwrap()), None)
        .await
        .unwrap();
    assert_eq!(PathBuf::from(&c.path), ws.join("app"));

    // Into the owner's default folder (Settings → General).
    let code = tmp.path().join("code");
    let d = gh.clone_repo("acme/app", None, Some(&code)).await.unwrap();
    assert!(d.cloned);
    assert_eq!(PathBuf::from(&d.path), code.join("acme/app"));

    // Bad names and missing repositories.
    assert!(gh.clone_repo("../etc", None, None).await.is_err());
    assert!(gh.clone_repo("acme/..", None, None).await.is_err());
    let missing = gh.clone_repo("acme/nope", None, None).await.unwrap_err();
    assert!(missing.to_string().contains("couldn't clone"));
    assert!(!tmp.path().join("repos/acme/nope").exists());
}

#[tokio::test]
async fn pull_state_reads_merged_and_uses_the_etag() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route(
        "/repos/{owner}/{name}/pulls/{n}",
        get(
            |h: HeaderMap, UrlPath((_o, _r, n)): UrlPath<(String, String, u64)>| async move {
                use axum::response::IntoResponse;
                if h.get("if-none-match").and_then(|v| v.to_str().ok()) == Some("\"v1\"") {
                    return StatusCode::NOT_MODIFIED.into_response();
                }
                match n {
                    1 => (
                        [("etag", "\"v1\"")],
                        Json(json!({ "state": "closed", "merged": true, "merged_at": "2026-11-26T00:00:00Z", "title": "Ship" })),
                    )
                        .into_response(),
                    2 => Json(json!({ "state": "open", "draft": true, "merged_at": null })).into_response(),
                    3 => Json(json!({ "state": "closed", "merged_at": null })).into_response(),
                    _ => StatusCode::NOT_FOUND.into_response(),
                }
            },
        ),
    );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github(&base, Some("Iv1.test"), tmp.path());

    assert_eq!(
        gh.pull_state("o/r", 1, None).await,
        PullCheck::Now {
            state: PrState::Merged,
            title: Some("Ship".into()),
            etag: Some("\"v1\"".into()),
            merge_sha: None,
        }
    );
    assert_eq!(
        gh.pull_state("o/r", 1, Some("\"v1\"")).await,
        PullCheck::Unchanged
    );
    assert!(matches!(
        gh.pull_state("o/r", 2, None).await,
        PullCheck::Now {
            state: PrState::Draft,
            ..
        }
    ));
    assert!(matches!(
        gh.pull_state("o/r", 3, None).await,
        PullCheck::Now {
            state: PrState::Closed,
            ..
        }
    ));
    assert_eq!(gh.pull_state("o/r", 4, None).await, PullCheck::Missing);
}

/// A pretend GitHub with one pull request (o/r#7) and its parts. Writes
/// need the owner's token and are counted.
async fn fake_pulls(writes: Arc<std::sync::Mutex<Vec<String>>>) -> String {
    use axum::routing::put;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let authed = |h: &HeaderMap| h.get("authorization").is_some();
    let w1 = Arc::clone(&writes);
    let w2 = Arc::clone(&writes);
    let w3 = Arc::clone(&writes);
    let app = Router::new()
        .route(
            "/repos/o/r/pulls/7",
            get(|h: HeaderMap| async move {
                // GitHub adds its own rendering only when asked for it.
                let full = h.get("accept").and_then(|v| v.to_str().ok()) == Some("application/vnd.github.full+json");
                let html = full.then_some("<p>Shows <code>files</code>.</p>");
                Json(json!({
                    "number": 7, "title": "Add the PR tab", "body": "Shows `files`.", "body_html": html, "state": "open",
                    "draft": false, "merged": false, "merged_at": null,
                    "html_url": "https://github.com/o/r/pull/7", "user": { "login": "builder" },
                    "head": { "ref": "feat/pr-tab", "sha": "abc123" }, "base": { "ref": "main" },
                    "additions": 12, "deletions": 3, "changed_files": 2, "commits": 1,
                    "mergeable": true, "mergeable_state": "unstable",
                    "created_at": "2026-11-26T10:00:00Z", "updated_at": "2026-11-26T11:00:00Z"
                }))
            }),
        )
        .route(
            "/repos/o/r/pulls/7/files",
            get(|| async {
                Json(json!([
                    { "filename": "src/a.ts", "status": "modified", "additions": 10, "deletions": 3, "patch": "@@ -1,3 +1,10 @@\n-old\n+new" },
                    { "filename": "logo.png", "status": "added", "additions": 0, "deletions": 0 }
                ]))
            }),
        )
        .route(
            "/repos/o/r/issues/7/comments",
            get(|| async {
                Json(json!([{ "user": { "login": "lucas" }, "body": "Looks good", "created_at": "2026-11-26T10:30:00Z" }]))
            }),
        )
        .route(
            "/repos/o/r/pulls/7/reviews",
            get(|h: HeaderMap| async move {
                let full = h.get("accept").and_then(|v| v.to_str().ok()) == Some("application/vnd.github-commitcomment.full+json");
                let html = full.then_some("<p>Fix the test</p>");
                Json(json!([
                    { "user": { "login": "reviewer" }, "state": "CHANGES_REQUESTED", "body": "Fix the test", "body_html": html, "submitted_at": "2026-11-26T10:20:00Z" },
                    { "user": { "login": "reviewer" }, "state": "COMMENTED", "body": "", "submitted_at": "2026-11-26T10:21:00Z" }
                ]))
            }),
        )
        .route(
            "/repos/o/r/pulls/7/comments",
            get(|| async {
                Json(json!([{ "user": { "login": "reviewer" }, "body": "off by one", "path": "src/a.ts", "line": 4, "created_at": "2026-11-26T10:21:00Z" }]))
            }),
        )
        .route(
            "/repos/o/r/commits/abc123/check-runs",
            get(|| async {
                Json(json!({ "check_runs": [
                    { "name": "lint", "status": "completed", "conclusion": "success", "html_url": "https://ci/lint" },
                    { "name": "test", "status": "completed", "conclusion": "failure", "html_url": "https://ci/test" }
                ] }))
            }),
        )
        // The app can't read commit statuses here; the rest still shows.
        .route("/repos/o/r/commits/abc123/status", get(|| async { StatusCode::FORBIDDEN }))
        .route(
            "/repos/o/r/issues/7/comments",
            post(move |h: HeaderMap, Json(b): Json<Value>| {
                let w = Arc::clone(&w1);
                async move {
                    if !authed(&h) {
                        return Err(StatusCode::UNAUTHORIZED);
                    }
                    w.lock().unwrap().push(format!("comment {}", b["body"].as_str().unwrap()));
                    Ok(Json(json!({ "id": 1 })))
                }
            }),
        )
        .route(
            "/repos/o/r/pulls/7/reviews",
            post(move |Json(b): Json<Value>| {
                let w = Arc::clone(&w2);
                async move {
                    w.lock().unwrap().push(format!("review {}", b["event"].as_str().unwrap()));
                    Json(json!({ "id": 2 }))
                }
            }),
        )
        .route(
            "/repos/o/r/pulls/7/merge",
            put(move |Json(b): Json<Value>| {
                let w = Arc::clone(&w3);
                async move {
                    let m = b["merge_method"].as_str().unwrap().to_owned();
                    if m == "rebase" {
                        return Err((StatusCode::METHOD_NOT_ALLOWED, Json(json!({ "message": "Pull Request is not mergeable" }))));
                    }
                    w.lock().unwrap().push(format!("merge {m}"));
                    Ok(Json(json!({ "merged": true })))
                }
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

fn sign_in(gh: &Github) {
    let saved = Saved {
        access_token: "user-token".into(),
        refresh_token: None,
        expires_at: None,
        login: "lucas".into(),
        avatar_url: None,
    };
    gh.store
        .set(ACCOUNT, &serde_json::to_string(&saved).unwrap())
        .unwrap();
}

#[tokio::test]
async fn reads_a_pull_request_with_its_files_checks_and_conversation() {
    let writes = Arc::new(std::sync::Mutex::new(Vec::new()));
    let base = fake_pulls(Arc::clone(&writes)).await;
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github(&base, Some("Iv1.test"), tmp.path());

    // Signed out still reads a public repository, but can't act.
    let pr = gh.pull("o/r", 7).await.unwrap();
    assert!(!pr.can_act);
    assert_eq!(pr.title, "Add the PR tab");
    // Bodies carry GitHub's own HTML, so the panel renders what github.com does.
    assert_eq!(
        pr.body_html.as_deref(),
        Some("<p>Shows <code>files</code>.</p>")
    );
    assert_eq!(pr.state, PrState::Open);
    assert_eq!(
        (pr.head.as_str(), pr.base.as_str()),
        ("feat/pr-tab", "main")
    );
    assert_eq!(pr.mergeable_state.as_deref(), Some("unstable"));
    assert_eq!(pr.files.len(), 2);
    assert_eq!(
        pr.files[0].patch.as_deref(),
        Some("@@ -1,3 +1,10 @@\n-old\n+new")
    );
    assert_eq!(pr.files[1].patch, None);
    // Failures first.
    let names: Vec<_> = pr.checks.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["test", "lint"]);
    // Oldest first; the empty "commented" review that only holds a line
    // comment is left out.
    let kinds: Vec<_> = pr.timeline.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, ["review", "line", "comment"]);
    assert_eq!(pr.timeline[0].state.as_deref(), Some("changes_requested"));
    assert_eq!(
        pr.timeline[0].body_html.as_deref(),
        Some("<p>Fix the test</p>")
    );
    assert_eq!(pr.timeline[1].path.as_deref(), Some("src/a.ts"));
    assert_eq!(pr.timeline[1].line, Some(4));

    assert!(matches!(
        gh.pull("o/r", 8).await,
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        gh.pull("not a repo", 7).await,
        Err(CoreError::BadRequest(_))
    ));
    // Acting needs the sign-in.
    assert!(matches!(
        gh.pull_comment("o/r", 7, "hi").await,
        Err(CoreError::Conflict(_))
    ));
    assert!(writes.lock().unwrap().is_empty());
}

#[tokio::test]
async fn comments_reviews_and_merges_as_the_owner() {
    let writes = Arc::new(std::sync::Mutex::new(Vec::new()));
    let base = fake_pulls(Arc::clone(&writes)).await;
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github(&base, Some("Iv1.test"), tmp.path());
    sign_in(&gh);

    assert!(gh.pull("o/r", 7).await.unwrap().can_act);
    gh.pull_comment("o/r", 7, "  Ship it  ").await.unwrap();
    assert!(matches!(
        gh.pull_comment("o/r", 7, "  ").await,
        Err(CoreError::BadRequest(_))
    ));
    gh.pull_review("o/r", 7, "approve", "").await.unwrap();
    // Asking for changes says what to change.
    assert!(matches!(
        gh.pull_review("o/r", 7, "request_changes", "").await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        gh.pull_review("o/r", 7, "lgtm", "x").await,
        Err(CoreError::BadRequest(_))
    ));
    gh.pull_merge("o/r", 7, None).await.unwrap();
    // GitHub's reason comes back as a conflict.
    match gh.pull_merge("o/r", 7, Some("rebase")).await {
        Err(CoreError::Conflict(why)) => assert!(why.contains("not mergeable")),
        other => panic!("{other:?}"),
    }
    assert!(matches!(
        gh.pull_merge("o/r", 7, Some("yolo")).await,
        Err(CoreError::BadRequest(_))
    ));
    assert_eq!(
        *writes.lock().unwrap(),
        ["comment Ship it", "review APPROVE", "merge merge"]
    );
}

#[tokio::test]
async fn reads_comments_on_and_closes_an_issue() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let state = Arc::new(std::sync::Mutex::new(
        json!({ "state": "open", "state_reason": null }),
    ));
    let (s1, s2) = (Arc::clone(&state), Arc::clone(&state));
    let app = Router::new()
        .route(
            "/repos/o/r/issues/9",
            get(move || {
                let st = s1.lock().unwrap().clone();
                async move {
                    Json(json!({
                        "number": 9, "title": "Tray icon vanishes", "body": "After sleep.",
                        "state": st["state"], "state_reason": st["state_reason"],
                        "html_url": "https://github.com/o/r/issues/9", "user": { "login": "lucas" },
                        "labels": [{ "name": "bug" }], "assignees": [{ "login": "builder" }]
                    }))
                }
            })
            .patch(move |Json(b): Json<Value>| {
                let st = Arc::clone(&s2);
                async move {
                    *st.lock().unwrap() = json!({ "state": b["state"], "state_reason": b["state_reason"] });
                    Json(json!({}))
                }
            }),
        )
        .route(
            "/repos/o/r/issues/9/comments",
            get(|| async { Json(json!([{ "user": { "login": "builder" }, "body": "Repro'd", "created_at": "2026-11-26T10:00:00Z" }])) })
                .post(|| async { Json(json!({ "id": 3 })) }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github(&base, Some("Iv1.test"), tmp.path());

    let issue = gh.issue("o/r", 9).await.unwrap();
    assert_eq!(
        (issue.title.as_str(), issue.state.as_str()),
        ("Tray icon vanishes", "open")
    );
    assert_eq!(issue.labels, ["bug"]);
    assert_eq!(issue.assignees, ["builder"]);
    assert_eq!(issue.comments.len(), 1);
    assert!(!issue.can_act);
    assert!(matches!(
        gh.issue("o/r", 10).await,
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        gh.issue_state("o/r", 9, "closed", None).await,
        Err(CoreError::Conflict(_))
    ));

    sign_in(&gh);
    gh.issue_comment("o/r", 9, "On it").await.unwrap();
    let closed = gh
        .issue_state("o/r", 9, "closed", Some("not_planned"))
        .await
        .unwrap();
    assert_eq!(
        (closed.state.as_str(), closed.state_reason.as_deref()),
        ("closed", Some("not_planned"))
    );
    assert!(matches!(
        gh.issue_state("o/r", 9, "closed", Some("meh")).await,
        Err(CoreError::BadRequest(_))
    ));
    assert_eq!(
        gh.issue_state("o/r", 9, "open", None).await.unwrap().state,
        "open"
    );
}

fn fake_gh(dir: &Path, token: &str) -> PathBuf {
    #[cfg(windows)]
    {
        let script = dir.join("gh.cmd");
        std::fs::write(&script, format!("@echo off\r\necho {token}\r\n")).unwrap();
        script
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::fs::PermissionsExt;
        let script = dir.join("gh");
        std::fs::write(&script, format!("#!/bin/sh\necho {token}\n")).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        // On Linux a program can't run while another test's child still holds
        // the handle it was written through (ETXTBSY): wait that out here.
        const ETXTBSY: i32 = 26;
        for _ in 0..200 {
            match std::process::Command::new(&script).output() {
                Err(e) if e.raw_os_error() == Some(ETXTBSY) => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                _ => break,
            }
        }
        script
    }
}

/// #850: signed out, a read borrows the token `gh auth token` prints (without
/// enabling writes); with none, the rate limit shows plain words and never
/// GitHub's text or the IP.
#[tokio::test]
async fn issue_reads_use_the_gh_token_and_hide_the_rate_limit_text() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(
            "/repos/o/r/issues/9",
            get(|h: HeaderMap| async move {
                if h.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer gh-token") {
                    return (
                        StatusCode::OK,
                        Json(json!({ "number": 9, "title": "Hi", "state": "open", "user": { "login": "l" } })),
                    );
                }
                (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "message": "API rate limit exceeded for 203.0.113.7." })),
                )
            }),
        )
        .route("/repos/o/r/issues/9/comments", get(|| async { Json(json!([])) }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let (gh, _rx) = github(&base, None, tmp.path());

    let err = gh.issue("o/r", 9).await.unwrap_err().to_string();
    assert!(
        !err.contains("203.0.113.7") && !err.contains("API rate limit"),
        "{err}"
    );
    assert!(err.contains("limiting requests"), "{err}");

    gh.set_gh_cli(Some(fake_gh(tmp.path(), "gh-token")));
    let issue = gh.issue("o/r", 9).await.unwrap();
    assert_eq!(issue.number, 9);
    assert!(!issue.can_act);
}

/// #850: a 401 from a stale `gh` fallback token never wipes a saved sign-in
/// and retries unauthenticated so public repositories still load.
#[tokio::test]
async fn stale_gh_token_retries_unauthenticated_and_keeps_saved_signin() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new()
        .route(
            "/repos/o/r/issues/9",
            get(|h: HeaderMap| async move {
                if h.get("authorization").is_some() {
                    return (
                        StatusCode::UNAUTHORIZED,
                        Json(json!({ "message": "Bad credentials" })),
                    );
                }
                (
                    StatusCode::OK,
                    Json(json!({ "number": 9, "title": "Public", "state": "open", "user": { "login": "l" } })),
                )
            }),
        )
        .route("/repos/o/r/issues/9/comments", get(|| async { Json(json!([])) }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let tmp = tempfile::tempdir().unwrap();
    let (tx, _rx) = broadcast::channel(64);
    // Unreachable `web` makes the refresh fail transiently without calling
    // `expired()`, so `maybe_token` falls back to `gh` while `saved()` stays.
    let gh = Github::new(
        GithubConfig {
            client_id: Some("Iv1.test".into()),
            app_slug: Some("ttyl-app".into()),
            web: "http://127.0.0.1:1".into(),
            api: base,
            clone_base: tmp.path().join("remote").display().to_string(),
            clone_root: tmp.path().join("repos"),
            checkouts_root: tmp.path().join("checkouts"),
        },
        Arc::new(MemoryStore::default()),
        tx,
    );
    gh.store
        .set(
            ACCOUNT,
            &serde_json::to_string(&Saved {
                access_token: "old-saved".into(),
                refresh_token: Some("refresh".into()),
                expires_at: Some(1),
                login: "lucas".into(),
                avatar_url: None,
            })
            .unwrap(),
        )
        .unwrap();
    gh.set_gh_cli(Some(fake_gh(tmp.path(), "stale-gh")));

    let issue = gh.issue("o/r", 9).await.unwrap();
    assert_eq!(issue.number, 9);
    assert!(!issue.can_act);
    assert!(gh.signed_in());
}
