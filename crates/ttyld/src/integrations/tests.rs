use std::sync::atomic::{AtomicU32, Ordering};

use axum::extract::Form;
use axum::routing::post;
use axum::Json;

use super::*;
use crate::secrets::MemoryStore;

/// A pretend provider: protected resource metadata, an authorization
/// server with dynamic registration, and a token endpoint.
struct Fake {
    base: String,
    refreshes: Arc<AtomicU32>,
}

async fn fake_provider(refuse_refresh: bool) -> Fake {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let refreshes = Arc::new(AtomicU32::new(0));
    let b = base.clone();
    let b2 = base.clone();
    let r = Arc::clone(&refreshes);
    let app = Router::new()
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(move || {
                let b = b.clone();
                async move {
                    Json(json!({ "resource": format!("{b}/mcp"), "authorization_servers": [b] }))
                }
            }),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(move || {
                let b = b2.clone();
                async move {
                    Json(json!({
                        "issuer": b,
                        "authorization_endpoint": format!("{b}/authorize"),
                        "token_endpoint": format!("{b}/token"),
                        "registration_endpoint": format!("{b}/register"),
                        "scopes_supported": ["read", "write"],
                    }))
                }
            }),
        )
        .route(
            "/register",
            post(|Json(body): Json<Value>| async move {
                assert_eq!(body["token_endpoint_auth_method"], "none");
                assert!(body["redirect_uris"][0]
                    .as_str()
                    .unwrap()
                    .starts_with("http://localhost:"));
                Json(json!({ "client_id": "dyn-client" }))
            }),
        )
        .route(
            "/token",
            post(move |Form(f): Form<HashMap<String, String>>| {
                let r = Arc::clone(&r);
                async move {
                    match f.get("grant_type").map(String::as_str) {
                        Some("authorization_code") => {
                            assert_eq!(f.get("code").map(String::as_str), Some("good"));
                            assert!(f.get("code_verifier").is_some_and(|v| v.len() == 64));
                            (
                                axum::http::StatusCode::OK,
                                Json(json!({
                                    "access_token": "at1",
                                    "refresh_token": "rt1",
                                    "expires_in": 1
                                })),
                            )
                        }
                        Some("refresh_token") if refuse_refresh => (
                            axum::http::StatusCode::BAD_REQUEST,
                            Json(
                                json!({ "error": "invalid_grant", "error_description": "revoked" }),
                            ),
                        ),
                        Some("refresh_token") => {
                            assert_eq!(f.get("refresh_token").map(String::as_str), Some("rt1"));
                            r.fetch_add(1, Ordering::SeqCst);
                            (
                                axum::http::StatusCode::OK,
                                Json(json!({ "access_token": "at2", "expires_in": 3600 })),
                            )
                        }
                        _ => (
                            axum::http::StatusCode::BAD_REQUEST,
                            Json(json!({ "error": "unsupported_grant_type" })),
                        ),
                    }
                }
            }),
        )
        .route(
            "/repos/o/r/pulls/{n}",
            get(
                |axum::extract::Path(n): axum::extract::Path<u64>| async move {
                    Json(match n {
                        7 => json!({ "state": "open", "merged": false, "title": "Add CSV export" }),
                        8 => {
                            json!({ "state": "closed", "merged": true, "merge_commit_sha": "abc8" })
                        }
                        _ => json!({ "state": "open", "merged": false, "title": "Red CI" }),
                    })
                },
            ),
        )
        .route(
            "/repos/o/r/pulls/{n}/merge",
            axum::routing::put(
                |axum::extract::Path(n): axum::extract::Path<u64>,
                 headers: axum::http::HeaderMap,
                 Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer gh-token");
                    if n == 7 {
                        // The sha says which method GitHub was asked for.
                        let sha = match body["merge_method"].as_str() {
                            Some("merge") => "deadbeef",
                            Some(other) => other,
                            None => "no method",
                        };
                        (
                            axum::http::StatusCode::OK,
                            Json(json!({ "merged": true, "sha": sha })),
                        )
                    } else {
                        (
                            axum::http::StatusCode::METHOD_NOT_ALLOWED,
                            Json(
                                json!({ "message": "Required status check \"test\" is failing." }),
                            ),
                        )
                    }
                },
            ),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Fake { base, refreshes }
}

fn provider(id: &str, fake: &Fake, registration: Registration) -> Provider {
    Provider {
        id: id.into(),
        name: id.to_uppercase(),
        blurb: "test".into(),
        category: "coding".into(),
        mcp_url: format!("{}/mcp", fake.base),
        registration,
        auth_metadata: None,
        scopes: None,
        extra_auth_params: vec![("prompt".into(), "consent".into())],
        send_resource: true,
        endpoints: None,
        rest_api: Some(fake.base.clone()),
        command: None,
        custom: false,
    }
}

struct Setup {
    _dir: tempfile::TempDir,
    data: PathBuf,
    integ: Arc<Integrations>,
    events: broadcast::Receiver<StreamEvent>,
    store: Arc<MemoryStore>,
}

fn setup(providers: Vec<Provider>) -> Setup {
    setup_with(providers, HashMap::new(), None)
}

fn setup_with(
    providers: Vec<Provider>,
    apps: HashMap<String, IntegrationApp>,
    gh_script: Option<&str>,
) -> Setup {
    let dir = tempfile::tempdir().unwrap();
    let gh_cli = gh_script.map(|script| {
        let p = dir.path().join("gh");
        std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    });
    let data = dir.path().join("data");
    let profiles = dir.path().join("profiles");
    std::fs::create_dir_all(profiles.join("default")).unwrap();
    std::fs::create_dir_all(profiles.join("work")).unwrap();
    let store = Arc::new(MemoryStore::default());
    let (tx, rx) = broadcast::channel(64);
    let integ = Integrations::new(
        IntegrationsConfig {
            data_dir: data.clone(),
            profiles_dir: profiles,
            helper: vec![
                "/Applications/ttyl.app/Contents/MacOS/ttyld".into(),
                "header".into(),
                "--socket".into(),
                "/Users/me/Library/Application Support/ttyl/ttyld.sock".into(),
            ],
            launcher: vec![
                "/Applications/ttyl.app/Contents/MacOS/ttyld".into(),
                "mcp".into(),
            ],
            server: vec![
                "/Applications/ttyl.app/Contents/MacOS/ttyld".into(),
                "serve".into(),
            ],
            callback_port: 0,
            providers,
            apps,
            gh_cli,
        },
        Arc::clone(&store) as Arc<dyn SecretStore>,
        tx,
    );
    Setup {
        _dir: dir,
        data,
        integ,
        events: rx,
        store,
    }
}

fn query_param(url: &str, key: &str) -> Option<String> {
    Url::parse(url)
        .unwrap()
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

async fn browser_returns(auth_url: &str, query: &str) -> String {
    let redirect = query_param(auth_url, "redirect_uri").unwrap();
    // The test hits 127.0.0.1 directly; a browser would resolve localhost.
    let redirect = redirect.replace("localhost", "127.0.0.1");
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("{redirect}?{query}"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap()
}

#[tokio::test]
async fn dynamic_sign_in_stores_tokens_and_refreshes_them() {
    let fake = fake_provider(false).await;
    let mut s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);

    let views = s.integ.list("default").unwrap();
    assert_eq!(views[0].state, IntegrationState::Disconnected);
    assert!(!views[0].needs_app);

    let started = s.integ.connect("fake", "default", None).await.unwrap();
    let url = &started.auth_url;
    assert!(url.starts_with(&format!("{}/authorize?", fake.base)));
    assert_eq!(query_param(url, "client_id").as_deref(), Some("dyn-client"));
    assert_eq!(
        query_param(url, "code_challenge_method").as_deref(),
        Some("S256")
    );
    assert_eq!(
        query_param(url, "resource"),
        Some(format!("{}/mcp", fake.base))
    );
    assert_eq!(query_param(url, "prompt").as_deref(), Some("consent"));
    // Dynamic clients take the server's default scopes.
    assert_eq!(query_param(url, "scope"), None);
    assert_eq!(
        s.integ.list("default").unwrap()[0].state,
        IntegrationState::Connecting
    );

    // A wrong state is refused and changes nothing.
    let page = browser_returns(url, "code=good&state=nope").await;
    assert!(page.contains("stale"), "{page}");

    let state = query_param(url, "state").unwrap();
    let page = browser_returns(url, &format!("code=good&state={state}")).await;
    assert!(
        page.contains("FAKE is connected to the default profile"),
        "{page}"
    );

    let v = &s.integ.list("default").unwrap()[0];
    assert_eq!(v.state, IntegrationState::Connected);
    assert!(v.connected_at.is_some());
    // Other profiles are untouched.
    assert_eq!(
        s.integ.list("work").unwrap()[0].state,
        IntegrationState::Disconnected
    );
    let mut saw_connected = false;
    while let Ok(ev) = s.events.try_recv() {
        if let StreamEvent::Integration { integration } = ev {
            saw_connected |= integration.state == IntegrationState::Connected;
        }
    }
    assert!(saw_connected);

    // The token lives in the store, never in the fragment.
    let grant = s.store.get("token:default:fake").unwrap().unwrap();
    assert!(grant.contains("at1"));
    let frag = std::fs::read_to_string(Integrations::fragment_path(&s.data, "default")).unwrap();
    assert!(!frag.contains("at1") && !frag.contains("rt1"));
    let frag: Value = serde_json::from_str(&frag).unwrap();
    let server = &frag["mcpServers"]["fake"];
    assert_eq!(server["type"], "http");
    assert_eq!(server["url"], format!("{}/mcp", fake.base));
    assert_eq!(
        server["headersHelper"],
        "/Applications/ttyl.app/Contents/MacOS/ttyld header --socket \
         '/Users/me/Library/Application Support/ttyl/ttyld.sock' fake default"
    );

    // expires_in was 1s, inside the refresh margin: the first use refreshes.
    let h = s.integ.headers("fake", "default").await.unwrap();
    assert_eq!(h["Authorization"], "Bearer at2");
    let h = s.integ.headers("fake", "default").await.unwrap();
    assert_eq!(h["Authorization"], "Bearer at2");
    assert_eq!(fake.refreshes.load(Ordering::SeqCst), 1);
    // The refresh token survives a refresh that doesn't rotate it.
    assert!(s
        .store
        .get("token:default:fake")
        .unwrap()
        .unwrap()
        .contains("rt1"));

    assert!(matches!(
        s.integ.headers("fake", "work").await,
        Err(CoreError::NotFound(_))
    ));

    let v = s.integ.disconnect("fake", "default").unwrap();
    assert_eq!(v.state, IntegrationState::Disconnected);
    assert_eq!(s.store.get("token:default:fake").unwrap(), None);
    let frag: Value = serde_json::from_str(
        &std::fs::read_to_string(Integrations::fragment_path(&s.data, "default")).unwrap(),
    )
    .unwrap();
    assert_eq!(frag["mcpServers"], json!({}));
}

#[tokio::test]
async fn a_refused_refresh_marks_the_integration_expired() {
    let fake = fake_provider(true).await;
    let s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);
    let url = s
        .integ
        .connect("fake", "default", None)
        .await
        .unwrap()
        .auth_url;
    let state = query_param(&url, "state").unwrap();
    browser_returns(&url, &format!("code=good&state={state}")).await;

    let err = s.integ.headers("fake", "default").await.unwrap_err();
    assert!(err.to_string().contains("revoked"), "{err}");
    let v = &s.integ.list("default").unwrap()[0];
    assert_eq!(v.state, IntegrationState::Expired);
    assert_eq!(v.note.as_deref(), Some("revoked"));
    // An expired server is left out of new sessions.
    let frag: Value = serde_json::from_str(
        &std::fs::read_to_string(Integrations::fragment_path(&s.data, "default")).unwrap(),
    )
    .unwrap();
    assert_eq!(frag["mcpServers"], json!({}));
}

#[tokio::test]
async fn owner_apps_are_needed_first_and_shared() {
    let fake = fake_provider(false).await;
    let app = |id| {
        let mut p = provider(
            id,
            &fake,
            Registration::App {
                app: "google".into(),
                console: "https://console.example".into(),
            },
        );
        p.send_resource = false;
        p
    };
    let s = setup(vec![app("mail"), app("files")]);
    let views = s.integ.list("default").unwrap();
    assert!(views.iter().all(|v| v.needs_app));
    assert_eq!(
        views[0].app_console.as_deref(),
        Some("https://console.example")
    );
    assert_eq!(
        views[0].redirect_uri.as_deref(),
        Some("http://localhost:47615/callback")
    );
    let err = s.integ.connect("mail", "default", None).await.unwrap_err();
    assert!(matches!(err, CoreError::BadRequest(_)), "{err}");

    let shared = s
        .integ
        .set_app(
            "mail",
            IntegrationApp {
                client_id: " my-client ".into(),
                client_secret: Some("shh".into()),
            },
        )
        .unwrap();
    assert_eq!(shared.len(), 2);
    assert!(s.integ.list("work").unwrap().iter().all(|v| !v.needs_app));
    assert!(s.store.get("app:google").unwrap().unwrap().contains("shh"));

    let url = s
        .integ
        .connect("files", "work", None)
        .await
        .unwrap()
        .auth_url;
    assert_eq!(query_param(&url, "client_id").as_deref(), Some("my-client"));
    // Owner apps ask for every scope the metadata lists.
    assert_eq!(query_param(&url, "scope").as_deref(), Some("read write"));
    assert_eq!(query_param(&url, "resource"), None);

    // Starting another sign-in abandons the first.
    let url2 = s
        .integ
        .connect("mail", "work", None)
        .await
        .unwrap()
        .auth_url;
    let v = s.integ.list("work").unwrap();
    assert_eq!(v[0].state, IntegrationState::Connecting);
    assert_eq!(v[1].state, IntegrationState::Disconnected);

    // The provider said no.
    let state = query_param(&url2, "state").unwrap();
    let page = browser_returns(&url2, &format!("error=access_denied&state={state}")).await;
    assert!(page.contains("Not connected"), "{page}");
    let v = &s.integ.list("work").unwrap()[0];
    assert_eq!(v.state, IntegrationState::Error);
    assert!(v.note.as_deref().unwrap().contains("access_denied"));
}

#[tokio::test]
async fn built_in_apps_need_no_setup_and_owner_apps_win() {
    let fake = fake_provider(false).await;
    let mut p = provider(
        "mail",
        &fake,
        Registration::App {
            app: "google".into(),
            console: "https://console.example".into(),
        },
    );
    p.send_resource = false;
    let apps = HashMap::from([(
        "google".to_owned(),
        IntegrationApp {
            client_id: "ttyl-client".into(),
            client_secret: Some("not-really-secret".into()),
        },
    )]);
    let s = setup_with(vec![p], apps, None);
    let v = &s.integ.list("default").unwrap()[0];
    assert!(!v.needs_app);

    let url = s
        .integ
        .connect("mail", "default", None)
        .await
        .unwrap()
        .auth_url;
    assert_eq!(
        query_param(&url, "client_id").as_deref(),
        Some("ttyl-client")
    );
    assert!(query_param(&url, "code_challenge").is_some());
    let state = query_param(&url, "state").unwrap();
    browser_returns(&url, &format!("code=good&state={state}")).await;
    assert_eq!(
        s.integ.list("default").unwrap()[0].state,
        IntegrationState::Connected
    );

    // An app the owner saves takes over.
    s.integ
        .set_app(
            "mail",
            IntegrationApp {
                client_id: "mine".into(),
                client_secret: None,
            },
        )
        .unwrap();
    let url = s
        .integ
        .connect("mail", "work", None)
        .await
        .unwrap()
        .auth_url;
    assert_eq!(query_param(&url, "client_id").as_deref(), Some("mine"));
}

#[test]
fn built_in_apps_need_a_secret() {
    // Whatever this build was given, every app it lists is complete:
    // Google's and Slack's come with a secret, Microsoft's public client
    // never has one.
    for (name, app) in builtin_apps() {
        assert!(!app.client_id.is_empty(), "{name}");
        if name == "microsoft" {
            assert!(app.client_secret.is_none(), "{name}");
        } else {
            assert!(
                app.client_secret.as_deref().is_some_and(|s| !s.is_empty()),
                "{name}"
            );
        }
    }
}

#[test]
fn outlook_is_served_by_ttyld_with_a_public_client() {
    let p = catalog().into_iter().find(|p| p.id == "outlook").unwrap();
    assert_eq!(
        p.registration,
        Registration::App {
            app: "microsoft".into(),
            console: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                .into(),
        }
    );
    assert!(p.scopes.as_deref().unwrap().contains("offline_access"));
    assert!(!p.scopes.as_deref().unwrap().contains("Mail.Send"));
    assert!(p.endpoints.is_some());
    assert!(SERVED.contains(&"outlook"));
}

#[tokio::test]
async fn unknown_names_are_refused() {
    let fake = fake_provider(false).await;
    let s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);
    assert!(matches!(s.integ.list("nope"), Err(CoreError::NotFound(_))));
    assert!(matches!(
        s.integ.list("../default"),
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        s.integ.connect("teams", "default", None).await,
        Err(CoreError::NotFound(_))
    ));
    assert!(matches!(
        s.integ.set_app("fake", IntegrationApp::default()),
        Err(CoreError::BadRequest(_))
    ));
}

#[test]
fn the_catalog_lists_the_builtins_then_the_hosted_apps() {
    let all = catalog();
    let ids: Vec<&str> = all.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        &ids[..7],
        ["linear", "github", "slack", "gmail", "drive", "outlook", "jira"]
    );
    assert!(all.len() > 40, "{}", all.len());
    let mut seen = std::collections::HashSet::new();
    let groups = [
        "coding",
        "docs",
        "work",
        "design",
        "research",
        "data",
        "business",
        "automation",
    ];
    for p in &all {
        assert!(seen.insert(p.id.clone()), "{} is listed twice", p.id);
        assert!(p.mcp_url.starts_with("https://"), "{}", p.id);
        assert!(groups.contains(&p.category.as_str()), "{}", p.id);
        assert!(!p.blurb.is_empty() && p.blurb.len() < 80, "{}", p.id);
        assert!(
            valid_profile_name(&p.id),
            "{} must be a short lowercase id",
            p.id
        );
    }
    // No chat app is a way in: no Telegram, WhatsApp or Discord.
    for banned in ["telegram", "whatsapp", "discord"] {
        assert!(!ids.contains(&banned));
    }
    let ctx = all.iter().find(|p| p.id == "context7").unwrap();
    assert_eq!(ctx.registration, Registration::None);
    let gh = catalog().into_iter().find(|p| p.id == "github").unwrap();
    // The ttyl GitHub App: nothing for the owner to register.
    assert_eq!(gh.registration, Registration::GithubApp);
    assert_eq!(gh.rest_api.as_deref(), Some("https://api.github.com"));
}

#[test]
fn shell_quoting() {
    assert_eq!(shell_quote("plain-word"), "plain-word");
    assert_eq!(shell_quote("has space"), "'has space'");
    assert_eq!(shell_quote("it's"), r"'it'\''s'");
    assert_eq!(shell_quote(""), "''");
}

#[tokio::test]
async fn github_merge_uses_the_profile_sign_in() {
    let fake = fake_provider(false).await;
    let s = setup(vec![github_app(&fake)]);
    let err = s
        .integ
        .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Merge)
        .await
        .unwrap_err();
    assert!(
        err.to_string()
            .contains("connect GitHub for the default profile"),
        "{err}"
    );
    s.integ
        .save_grant(
            "default",
            "github",
            &Grant {
                access_token: "gh-token".into(),
                refresh_token: None,
                expires_at: None,
                token_endpoint: format!("{}/token", fake.base),
                client_id: "app".into(),
                client_secret: Some("shh".into()),
                resource: None,
            },
            None,
        )
        .unwrap();
    assert_eq!(
        s.integ
            .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Merge)
            .await
            .unwrap(),
        "deadbeef"
    );
    assert_eq!(
        s.integ
            .github_merge("default", "o/r", 8, ttyl_api::api::MergeMethod::Merge)
            .await
            .unwrap(),
        "abc8"
    );
    // The merge card's pick reaches GitHub.
    assert_eq!(
        s.integ
            .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Squash)
            .await
            .unwrap(),
        "squash"
    );
    let err = s
        .integ
        .github_merge("default", "o/r", 9, ttyl_api::api::MergeMethod::Merge)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("status check"), "{err}");
}

fn github_app(fake: &Fake) -> Provider {
    provider(
        "github",
        fake,
        Registration::App {
            app: "github".into(),
            console: "https://github.com/settings/applications/new".into(),
        },
    )
}

#[tokio::test]
#[cfg(unix)]
async fn github_merge_falls_back_to_the_gh_sign_in() {
    let fake = fake_provider(false).await;
    let signed_in = r#"[ "$*" = "auth token" ] && echo gh-token"#;
    let s = setup_with(vec![github_app(&fake)], HashMap::new(), Some(signed_in));
    assert_eq!(
        s.integ
            .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Merge)
            .await
            .unwrap(),
        "deadbeef"
    );

    let signed_out = "echo 'not logged in to any GitHub hosts' >&2; exit 1";
    let s = setup_with(vec![github_app(&fake)], HashMap::new(), Some(signed_out));
    let err = s
        .integ
        .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Merge)
        .await
        .unwrap_err();
    assert!(
        err.to_string()
            .contains("connect GitHub for the default profile"),
        "{err}"
    );
    assert!(err.to_string().contains("gh auth login"), "{err}");
}

#[tokio::test]
#[cfg(unix)]
async fn github_merge_prefers_the_apps_sign_in_over_gh() {
    let fake = fake_provider(false).await;
    let s = setup_with(
        vec![github_app(&fake)],
        HashMap::new(),
        Some("echo other-token"),
    );
    s.integ
        .save_grant(
            "default",
            "github",
            &Grant {
                access_token: "gh-token".into(),
                refresh_token: None,
                expires_at: None,
                token_endpoint: format!("{}/token", fake.base),
                client_id: "app".into(),
                client_secret: Some("shh".into()),
                resource: None,
            },
            None,
        )
        .unwrap();
    assert_eq!(
        s.integ
            .github_merge("default", "o/r", 7, ttyl_api::api::MergeMethod::Merge)
            .await
            .unwrap(),
        "deadbeef"
    );
}

fn fragment(s: &Setup, profile: &str) -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(Integrations::fragment_path(&s.data, profile)).unwrap(),
    )
    .unwrap()
}

#[tokio::test]
async fn one_sign_in_reaches_the_profiles_picked() {
    let fake = fake_provider(false).await;
    let s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);

    // An empty list or a profile that doesn't exist is refused.
    assert!(matches!(
        s.integ.connect("fake", SHARED, Some(vec![])).await,
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        s.integ
            .connect("fake", SHARED, Some(vec!["nope".into()]))
            .await,
        Err(CoreError::NotFound(_))
    ));
    // A list belongs to the shared scope only.
    assert!(matches!(
        s.integ
            .connect("fake", "default", Some(vec!["work".into()]))
            .await,
        Err(CoreError::BadRequest(_))
    ));

    let url = s
        .integ
        .connect("fake", SHARED, Some(vec!["work".into()]))
        .await
        .unwrap()
        .auth_url;
    let state = query_param(&url, "state").unwrap();
    let page = browser_returns(&url, &format!("code=good&state={state}")).await;
    assert!(page.contains("connected for your mates"), "{page}");
    assert!(s.store.get("token:*:fake").unwrap().is_some());

    // Only `work` gets it, through the shared sign-in.
    let work = fragment(&s, "work");
    assert!(work["mcpServers"]["fake"]["headersHelper"]
        .as_str()
        .unwrap()
        .ends_with("fake '*'"));
    assert_eq!(fragment(&s, "default")["mcpServers"], json!({}));
    let shared = &s.integ.list(SHARED).unwrap()[0];
    assert_eq!(shared.state, IntegrationState::Connected);
    assert_eq!(shared.profiles, Some(vec!["work".to_string()]));
    let w = &s.integ.list("work").unwrap()[0];
    assert!(w.shared && w.state == IntegrationState::Connected);
    let d = &s.integ.list("default").unwrap()[0];
    assert!(!d.shared && d.state == IntegrationState::Disconnected);
    assert_eq!(s.integ.connected("work"), ["fake"]);
    assert!(s.integ.connected("default").is_empty());
    let h = s.integ.headers("fake", "work").await.unwrap();
    assert_eq!(h["Authorization"], "Bearer at2");
    assert!(matches!(
        s.integ.headers("fake", "default").await,
        Err(CoreError::NotFound(_))
    ));

    // Every profile, including ones made later.
    s.integ.set_profiles("fake", None).unwrap();
    assert!(fragment(&s, "default")["mcpServers"]["fake"].is_object());
    assert_eq!(s.integ.connected("default"), ["fake"]);
    assert!(s.integ.list("default").unwrap()[0].shared);

    // A profile's own sign-in wins over the shared one.
    let url = s
        .integ
        .connect("fake", "default", None)
        .await
        .unwrap()
        .auth_url;
    let state = query_param(&url, "state").unwrap();
    browser_returns(&url, &format!("code=good&state={state}")).await;
    assert!(
        fragment(&s, "default")["mcpServers"]["fake"]["headersHelper"]
            .as_str()
            .unwrap()
            .ends_with("fake default")
    );
    assert!(!s.integ.list("default").unwrap()[0].shared);

    // Removing a profile takes it off the shared lists.
    s.integ
        .set_profiles("fake", Some(vec!["work".into(), "default".into()]))
        .unwrap();
    s.integ.forget_profile("work");
    assert_eq!(
        s.integ.list(SHARED).unwrap()[0].profiles,
        Some(vec!["default".to_string()])
    );

    // Disconnecting the shared scope leaves the profile's own.
    s.integ.disconnect("fake", SHARED).unwrap();
    assert_eq!(s.store.get("token:*:fake").unwrap(), None);
    assert!(fragment(&s, "default")["mcpServers"]["fake"].is_object());
    assert!(matches!(
        s.integ.set_profiles("fake", None),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn apps_without_a_sign_in_connect_at_once() {
    let fake = fake_provider(false).await;
    let s = setup(vec![provider("docs", &fake, Registration::None)]);
    let v = &s.integ.list(SHARED).unwrap()[0];
    assert_eq!(v.sign_in, "none");
    let started = s.integ.connect("docs", SHARED, None).await.unwrap();
    assert!(started.done && started.auth_url.is_empty());
    let server = &fragment(&s, "default")["mcpServers"]["docs"];
    assert_eq!(server["url"], format!("{}/mcp", fake.base));
    assert!(server.get("headersHelper").is_none());
    assert!(s.integ.headers("docs", "default").await.unwrap().is_empty());
    assert_eq!(
        s.integ.list("work").unwrap()[0].state,
        IntegrationState::Connected
    );
}

#[tokio::test]
async fn switching_an_app_off_keeps_its_sign_in() {
    let fake = fake_provider(false).await;
    let mut s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);
    // Nothing to switch before it is connected.
    assert!(matches!(
        s.integ.set_enabled("fake", "default", false),
        Err(CoreError::NotFound(_))
    ));
    let url = s
        .integ
        .connect("fake", SHARED, None)
        .await
        .unwrap()
        .auth_url;
    let state = query_param(&url, "state").unwrap();
    browser_returns(&url, &format!("code=good&state={state}")).await;
    let token = s.store.get("token:*:fake").unwrap();
    assert!(token.is_some());
    assert!(fragment(&s, "default")["mcpServers"]["fake"].is_object());
    assert!(s.integ.list("default").unwrap()[0].enabled);
    while s.events.try_recv().is_ok() {}

    // Off from a profile's list switches the shared connection off.
    let v = s.integ.set_enabled("fake", "default", false).unwrap();
    assert!(!v.enabled && v.shared);
    assert_eq!(v.state, IntegrationState::Connected);
    for p in ["default", "work"] {
        assert_eq!(fragment(&s, p)["mcpServers"], json!({}));
        assert!(s.integ.connected(p).is_empty());
        assert!(!s.integ.list(p).unwrap()[0].enabled);
    }
    assert!(matches!(
        s.events.try_recv(),
        Ok(StreamEvent::Integration { integration }) if !integration.enabled
    ));
    // The sign-in and the connection stay; the state file says so.
    assert_eq!(s.store.get("token:*:fake").unwrap(), token);
    let saved: Value = serde_json::from_str(
        &std::fs::read_to_string(s.data.join("integrations/state.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(saved["profiles"]["*"]["fake"]["enabled"], false);

    // Back on.
    assert!(s.integ.set_enabled("fake", SHARED, true).unwrap().enabled);
    assert!(fragment(&s, "work")["mcpServers"]["fake"].is_object());
    assert_eq!(s.integ.connected("default"), ["fake"]);
}

#[test]
fn connections_from_before_the_switch_are_on() {
    let v: IntegrationView = serde_json::from_value(json!({
        "id": "x", "name": "X", "blurb": "", "profile": "default",
        "state": "connected", "needs_app": false
    }))
    .unwrap();
    assert!(v.enabled);
    let e: Entry = serde_json::from_value(json!({ "connected_at": 1 })).unwrap();
    assert!(e.enabled);
}

/// An MCP server that answers `initialize` with `status`.
async fn probe_server(status: u16) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().route(
        "/mcp",
        post(move || async move {
            (
                axum::http::StatusCode::from_u16(status).unwrap(),
                Json(json!({ "jsonrpc": "2.0", "id": 1, "result": {} })),
            )
        }),
    );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("{base}/mcp")
}

fn custom(name: &str) -> ttyl_api::api::AddCustomApp {
    ttyl_api::api::AddCustomApp {
        name: name.into(),
        ..Default::default()
    }
}

/// Every file ttyld wrote, for checking no key reached one.
fn all_files(dir: &std::path::Path) -> String {
    let mut out = String::new();
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            out += &all_files(&p);
        } else {
            out += &std::fs::read_to_string(&p).unwrap_or_default();
        }
    }
    out
}

#[tokio::test]
async fn custom_apps_with_a_key_keep_it_in_the_store() {
    let s = setup(vec![]);
    let mut req = custom("Acme Search");
    req.url = Some("https://mcp.acme.test/mcp".into());
    req.headers
        .insert("Authorization".into(), " Bearer sk-secret ".into());
    req.profiles = Some(vec!["work".into()]);
    let v = s.integ.add_custom(req).await.unwrap();
    assert_eq!(v.id, "acme-search");
    assert_eq!(v.sign_in, "key");
    assert_eq!(v.state, IntegrationState::Connected);
    assert!(v.custom);
    assert_eq!(v.address.as_deref(), Some("https://mcp.acme.test/mcp"));
    assert_eq!(v.category, "custom");
    assert_eq!(v.profiles, Some(vec!["work".to_string()]));

    // Only the profile picked gets it, through the helper.
    let server = &fragment(&s, "work")["mcpServers"]["acme-search"];
    assert_eq!(server["url"], "https://mcp.acme.test/mcp");
    assert!(server["headersHelper"]
        .as_str()
        .unwrap()
        .ends_with("acme-search '*'"));
    assert!(fragment(&s, "default")["mcpServers"]
        .get("acme-search")
        .is_none());
    let h = s.integ.headers("acme-search", "work").await.unwrap();
    assert_eq!(h["Authorization"], "Bearer sk-secret");
    assert!(s.integ.headers("acme-search", "default").await.is_err());
    assert!(!all_files(&s.data).contains("sk-secret"));

    // The same server twice, or one from the list, is refused.
    let mut again = custom("Acme again");
    again.url = Some("https://mcp.acme.test/mcp/".into());
    again.sign_in = Some("none".into());
    assert!(matches!(
        s.integ.add_custom(again).await,
        Err(CoreError::Conflict(_))
    ));

    // A restart lists it again.
    let reloaded = Integrations::new(
        IntegrationsConfig {
            data_dir: s.data.clone(),
            profiles_dir: s._dir.path().join("profiles"),
            helper: vec!["ttyld".into(), "header".into()],
            launcher: vec!["ttyld".into(), "mcp".into()],
            server: vec!["ttyld".into(), "serve".into()],
            callback_port: 0,
            providers: vec![],
            apps: HashMap::new(),
            gh_cli: None,
        },
        Arc::clone(&s.store) as Arc<dyn SecretStore>,
        broadcast::channel(4).0,
    );
    let listed = reloaded.list("work").unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].state, IntegrationState::Connected);
    assert_eq!(
        reloaded.headers("acme-search", "work").await.unwrap()["Authorization"],
        "Bearer sk-secret"
    );

    // Removing it forgets the key, the listing and the server.
    let mut events = s.integ.events.subscribe();
    s.integ.remove_custom("acme-search").unwrap();
    assert!(s
        .store
        .get(&token_account(SHARED, "acme-search"))
        .unwrap()
        .is_none());
    assert!(s.integ.list("work").unwrap().is_empty());
    assert!(fragment(&s, "work")["mcpServers"]
        .get("acme-search")
        .is_none());
    assert!(matches!(
        events.recv().await.unwrap(),
        StreamEvent::IntegrationRemoved { id } if id == "acme-search"
    ));
    assert!(matches!(
        s.integ.remove_custom("acme-search"),
        Err(CoreError::NotFound(_))
    ));
}

#[tokio::test]
async fn custom_commands_run_directly_or_through_ttyld_with_keys() {
    let s = setup(vec![]);
    let mut plain = custom("Files");
    plain.command = Some("npx".into());
    plain.args = vec![
        "-y".into(),
        "@acme/files".into(),
        "/Users/me/my notes".into(),
    ];
    let v = s.integ.add_custom(plain).await.unwrap();
    assert_eq!(v.sign_in, "none");
    assert_eq!(
        v.address.as_deref(),
        Some("npx -y @acme/files '/Users/me/my notes'")
    );
    let server = &fragment(&s, "default")["mcpServers"]["files"];
    assert_eq!(server["type"], "stdio");
    assert_eq!(server["command"], "npx");
    assert_eq!(server["args"][2], "/Users/me/my notes");

    let mut keyed = custom("Files");
    keyed.command = Some("uvx".into());
    keyed.args = vec!["acme-mcp".into()];
    keyed.env.insert("ACME_TOKEN".into(), "tok-123".into());
    let v = s.integ.add_custom(keyed).await.unwrap();
    assert_eq!(v.id, "files-2");
    assert_eq!(v.sign_in, "key");
    let server = &fragment(&s, "work")["mcpServers"]["files-2"];
    assert_eq!(
        server["command"],
        "/Applications/ttyl.app/Contents/MacOS/ttyld"
    );
    assert_eq!(server["args"], json!(["mcp", "files-2", "*"]));
    let launch = s.integ.launch("files-2", "work").unwrap();
    assert_eq!(launch.command, "uvx");
    assert_eq!(launch.args, vec!["acme-mcp"]);
    assert_eq!(launch.env["ACME_TOKEN"], "tok-123");
    assert!(!all_files(&s.data).contains("tok-123"));

    // Headers go with addresses, variables with commands.
    let mut wrong = custom("Wrong");
    wrong.command = Some("acme".into());
    wrong.headers.insert("X-Key".into(), "k".into());
    assert!(matches!(
        s.integ.add_custom(wrong).await,
        Err(CoreError::BadRequest(_))
    ));
    let mut bad_env = custom("Wrong");
    bad_env.command = Some("acme".into());
    bad_env.env.insert("1BAD".into(), "k".into());
    assert!(matches!(
        s.integ.add_custom(bad_env).await,
        Err(CoreError::BadRequest(_))
    ));
}

#[tokio::test]
async fn custom_addresses_are_asked_whether_they_want_a_sign_in() {
    let fake = fake_provider(false).await;
    let s = setup(vec![provider("fake", &fake, Registration::Dynamic)]);

    let mut open = custom("Open docs");
    open.url = Some(probe_server(200).await);
    let v = s.integ.add_custom(open).await.unwrap();
    assert_eq!(v.sign_in, "none");
    assert_eq!(v.state, IntegrationState::Connected);

    let mut closed = custom("Locked");
    closed.url = Some(probe_server(401).await);
    let v = s.integ.add_custom(closed).await.unwrap();
    assert_eq!(v.sign_in, "browser");
    assert_eq!(v.state, IntegrationState::Disconnected);

    let mut missing = custom("Missing");
    missing.url = Some(probe_server(404).await);
    let err = s.integ.add_custom(missing).await.unwrap_err();
    assert!(err.to_string().contains("404"), "{err}");

    // A server from the list is connected there instead.
    let mut listed = custom("Fake again");
    listed.url = Some(format!("{}/mcp", fake.base));
    listed.sign_in = Some("browser".into());
    let err = s.integ.add_custom(listed).await.unwrap_err();
    assert!(err.to_string().contains("in the list already"), "{err}");

    // Apps from the list can't be removed, only disconnected.
    assert!(matches!(
        s.integ.remove_custom("fake"),
        Err(CoreError::BadRequest(_))
    ));
    assert!(matches!(
        s.integ.add_custom(custom("No server")).await,
        Err(CoreError::BadRequest(_))
    ));
}

/// A pretend github.com for the device sign-in: pending once, then yes.
async fn fake_github_login() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let polls = Arc::new(AtomicU32::new(0));
    let app = Router::new()
        .route(
            "/login/device/code",
            post(|Form(f): Form<HashMap<String, String>>| async move {
                assert_eq!(f.get("client_id").map(String::as_str), Some("Iv1.test"));
                assert!(!f.contains_key("client_secret"));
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
                    assert!(!f.contains_key("client_secret"));
                    if polls.fetch_add(1, Ordering::SeqCst) == 0 {
                        return Json(json!({ "error": "authorization_pending" }));
                    }
                    Json(json!({ "access_token": "ghu-app-token", "token_type": "bearer" }))
                }
            }),
        )
        .route("/user", get(|| async { Json(json!({ "login": "lucas" })) }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

#[tokio::test]
async fn github_connects_through_the_ttyl_github_app() {
    let base = fake_github_login().await;
    let fake = Fake {
        base: base.clone(),
        refreshes: Arc::new(AtomicU32::new(0)),
    };
    let mut s = setup(vec![provider("github", &fake, Registration::GithubApp)]);
    let gh = crate::github::Github::new(
        crate::github::GithubConfig {
            client_id: Some("Iv1.test".into()),
            app_slug: Some("ttyl-codes".into()),
            web: base.clone(),
            api: base.clone(),
            clone_base: base.clone(),
            clone_root: s.data.join("repos"),
            checkouts_root: s.data.join("checkouts"),
        },
        Arc::new(MemoryStore::default()),
        s.integ.events.clone(),
    );
    s.integ.set_github(Arc::clone(&gh));

    let before = &s.integ.list("default").unwrap()[0];
    assert_eq!(before.sign_in, "github_app");
    assert!(!before.needs_app && before.app_console.is_none());
    assert_eq!(
        before.install_url.as_deref(),
        Some(format!("{base}/apps/ttyl-codes/installations/new").as_str())
    );

    // Signed out: a device code to type on GitHub, no secret anywhere.
    let started = s.integ.connect("github", "default", None).await.unwrap();
    assert!(!started.done);
    assert_eq!(started.user_code.as_deref(), Some("ABCD-1234"));
    assert_eq!(started.auth_url, "https://github.com/login/device");
    assert_eq!(
        s.integ.list("default").unwrap()[0].state,
        IntegrationState::Connecting
    );

    // GitHub says yes: the profile is connected.
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(5), s.events.recv())
            .await
            .expect("an event")
            .unwrap();
        if let StreamEvent::Integration { integration: i } = ev {
            if i.profile == "default" && i.state == IntegrationState::Connected {
                break;
            }
        }
    }
    let h = s.integ.headers("github", "default").await.unwrap();
    assert_eq!(h["Authorization"], "Bearer ghu-app-token");
    assert!(fragment(&s, "default")["mcpServers"]["github"]["headersHelper"].is_string());
    assert!(s.integ.headers("github", "work").await.is_err());

    // Another profile reuses the sign-in at once.
    let work = s.integ.connect("github", "work", None).await.unwrap();
    assert!(work.done && work.user_code.is_none());
    assert_eq!(
        s.integ.headers("github", "work").await.unwrap()["Authorization"],
        "Bearer ghu-app-token"
    );

    // Signing out of GitHub leaves the connection asking for a sign-in.
    gh.logout().unwrap();
    let after = &s.integ.list("default").unwrap()[0];
    assert_eq!(after.state, IntegrationState::Expired);
    assert!(s.integ.headers("github", "default").await.is_err());
}

/// A server like Vercel's: the resource ends in a slash, and the
/// authorization server takes metadata URLs as client ids.
async fn metadata_client_provider() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (b, b2) = (base.clone(), base.clone());
    let app = Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(move || {
                let b = b.clone();
                async move {
                    Json(json!({
                        "resource": format!("{b}/"),
                        "authorization_servers": [b],
                        "scopes_supported": ["openid"],
                    }))
                }
            }),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(move || {
                let b = b2.clone();
                async move {
                    Json(json!({
                        "issuer": b,
                        "authorization_endpoint": format!("{b}/authorize"),
                        "token_endpoint": format!("{b}/token"),
                        "registration_endpoint": format!("{b}/register"),
                        "client_id_metadata_document_supported": true,
                        "scopes_supported": ["openid", "email", "offline_access"],
                    }))
                }
            }),
        )
        .route(
            "/register",
            post(|Json(body): Json<Value>| async move {
                assert_eq!(body["scope"], "openid offline_access");
                Json(json!({ "client_id": "dyn-client" }))
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    base
}

#[tokio::test]
async fn the_advertised_resource_and_metadata_client_ids_are_used() {
    let base = metadata_client_provider().await;
    let p = Provider {
        id: "vercelish".into(),
        name: "Vercelish".into(),
        blurb: String::new(),
        category: "coding".into(),
        mcp_url: base.clone(),
        registration: Registration::Dynamic,
        auth_metadata: None,
        scopes: None,
        extra_auth_params: vec![],
        send_resource: true,
        endpoints: None,
        rest_api: None,
        command: None,
        custom: false,
    };
    let s = setup(vec![p.clone()]);
    let server = s.integ.discover(&p).await.unwrap();
    assert!(server.metadata_client_ids);
    assert_eq!(server.resource, Some(format!("{base}/")));

    // On the fixed callback, the metadata URL is the client id: no registration.
    let redirect = format!("http://localhost:{CALLBACK_PORT}/callback");
    let (url, pending) = s.integ.begin(&p, SHARED, None, &redirect).await.unwrap();
    assert_eq!(pending.client_id, CLIENT_METADATA_URL);
    assert_eq!(
        query_param(&url, "client_id").as_deref(),
        Some(CLIENT_METADATA_URL)
    );
    assert_eq!(query_param(&url, "resource"), Some(format!("{base}/")));
    assert_eq!(pending.resource, Some(format!("{base}/")));
    assert_eq!(
        query_param(&url, "scope").as_deref(),
        Some("openid offline_access")
    );

    // A server that refuses the metadata URL gets a registered client next time.
    let state = pending.state.clone();
    *s.integ.pending.lock().unwrap() = Some(pending);
    let err = s
        .integ
        .finish(CallbackQuery {
            code: None,
            state: Some(state),
            error: Some("invalid_client".into()),
            error_description: None,
        })
        .await
        .unwrap_err();
    assert!(err.contains("Connect again"), "{err}");
    let (_, again) = s.integ.begin(&p, SHARED, None, &redirect).await.unwrap();
    assert_eq!(again.client_id, "dyn-client");
}

#[test]
fn the_metadata_document_matches_the_callback() {
    let doc: Value =
        serde_json::from_str(include_str!("../../../../site/public/oauth/client.json")).unwrap();
    assert_eq!(doc["client_id"], CLIENT_METADATA_URL);
    let uris: Vec<&str> = doc["redirect_uris"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect();
    assert!(uris.iter().all(|u| redirect_listed(u)));
    assert!(redirect_listed(&format!(
        "http://localhost:{CALLBACK_PORT}/callback"
    )));
    assert!(!redirect_listed("http://localhost:1234/callback"));
    assert!(same_resource(
        "https://mcp.vercel.com/",
        "https://mcp.vercel.com"
    ));
    assert!(!same_resource(
        "https://evil.example/",
        "https://mcp.vercel.com"
    ));
    assert!(same_resource(
        "https://mcp.evernote.com",
        "https://mcp.evernote.com/mcp"
    ));
    assert!(!same_resource(
        "http://mcp.vercel.com/",
        "https://mcp.vercel.com"
    ));
    let v = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert_eq!(dynamic_scopes(&v(&[]), &v(&["offline_access"])), None);
    assert_eq!(
        dynamic_scopes(&v(&["mcp"]), &v(&["mcp", "offline_access"])).as_deref(),
        Some("mcp offline_access")
    );
    assert_eq!(
        dynamic_scopes(&v(&["read", "offline_access"]), &v(&["offline_access"])).as_deref(),
        Some("read offline_access")
    );
    assert_eq!(
        dynamic_scopes(&v(&["read"]), &v(&[])).as_deref(),
        Some("read")
    );
}

#[tokio::test]
async fn outlook_runs_ttylds_own_server_with_no_secret() {
    let fake = fake_provider(false).await;
    let mut outlook = provider(
        "outlook",
        &fake,
        Registration::App {
            app: "microsoft".into(),
            console: "https://entra.microsoft.com".into(),
        },
    );
    outlook.scopes = Some(MICROSOFT_SCOPES.into());
    outlook.send_resource = false;
    let apps = HashMap::from([(
        "microsoft".to_owned(),
        IntegrationApp {
            client_id: "ms-public".into(),
            client_secret: None,
        },
    )]);
    let s = setup_with(vec![outlook], apps, None);
    assert!(!s.integ.list("default").unwrap()[0].needs_app);

    let url = s
        .integ
        .connect("outlook", "default", None)
        .await
        .unwrap()
        .auth_url;
    assert_eq!(query_param(&url, "client_id").as_deref(), Some("ms-public"));
    assert_eq!(
        query_param(&url, "scope").as_deref(),
        Some(MICROSOFT_SCOPES)
    );
    assert_eq!(query_param(&url, "resource"), None);
    let state = query_param(&url, "state").unwrap();
    let page = browser_returns(&url, &format!("code=good&state={state}")).await;
    assert!(page.contains("connected"), "{page}");

    let grant: Value =
        serde_json::from_str(&s.store.get("token:default:outlook").unwrap().unwrap()).unwrap();
    assert!(grant["client_secret"].is_null());
    let server = &fragment(&s, "default")["mcpServers"]["outlook"];
    assert_eq!(server["type"], "stdio");
    assert_eq!(
        server["command"],
        "/Applications/ttyl.app/Contents/MacOS/ttyld"
    );
    assert_eq!(server["args"], json!(["serve", "outlook", "default"]));
    assert!(server.get("headersHelper").is_none());
}
