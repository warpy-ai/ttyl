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
                        { "full_name": "warpy-ai/clippy", "private": true, "description": "ttyl", "pushed_at": "2026-11-25T00:00:00Z" }
                    ])
                } else {
                    // The same repository through another installation.
                    json!([{ "full_name": "warpy-ai/clippy", "private": true }])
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
    assert_eq!(names, ["warpy-ai/clippy", "warpy-ai/old"]);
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
    let a = gh.clone_repo("acme/app", None).await.unwrap();
    assert!(a.cloned);
    assert_eq!(PathBuf::from(&a.path), tmp.path().join("repos/acme/app"));
    assert!(tmp.path().join("repos/acme/app/README.md").exists());
    // The token never lands in the clone's config.
    let config = std::fs::read_to_string(tmp.path().join("repos/acme/app/.git/config")).unwrap();
    assert!(!config.contains("extraheader") && !config.contains("user-token"));

    // Again: the checkout is reused.
    let b = gh.clone_repo("acme/app", None).await.unwrap();
    assert!(!b.cloned);

    // Into a workspace folder.
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let c = gh
        .clone_repo("acme/app", Some(ws.to_str().unwrap()))
        .await
        .unwrap();
    assert_eq!(PathBuf::from(&c.path), ws.join("app"));

    // Bad names and missing repositories.
    assert!(gh.clone_repo("../etc", None).await.is_err());
    assert!(gh.clone_repo("acme/..", None).await.is_err());
    let missing = gh.clone_repo("acme/nope", None).await.unwrap_err();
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
