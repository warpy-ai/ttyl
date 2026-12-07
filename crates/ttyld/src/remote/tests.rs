use super::*;
use axum::routing::get;
use tower::ServiceExt;

const ME: i64 = 7;

struct Fake;

impl Tailnet for Fake {
    fn status(&self) -> Result<SelfNode, String> {
        Ok(node())
    }
    fn whois(&self, ip: IpAddr) -> Result<Peer, String> {
        match ip.to_string().as_str() {
            "100.64.0.2" => Ok(Peer {
                user_id: ME,
                login: "lucas@example.com".into(),
                tags: vec![],
            }),
            "100.64.0.3" => Ok(Peer {
                user_id: 99,
                login: "friend@example.com".into(),
                tags: vec![],
            }),
            "100.64.0.4" => Ok(Peer {
                user_id: ME,
                login: "tagged-devices".into(),
                tags: vec!["tag:server".into()],
            }),
            _ => Err("no such peer".into()),
        }
    }
}

fn node() -> SelfNode {
    SelfNode {
        dns_name: "mac.tail1.ts.net".into(),
        ips: vec!["100.64.0.1".parse().unwrap()],
        user_id: ME,
        login: "lucas@example.com".into(),
    }
}

fn setup() -> (Arc<Remote>, Router, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let (tx, _) = broadcast::channel(16);
    let r = Remote::new(dir.path(), "Lucas's Mac".into(), Arc::new(Fake), tx);
    r.set_enabled(true);
    r.lock().node = Some(node());
    let app = Router::new()
        .route("/v1/health", get(|| async { "ok" }))
        .route("/v1/mates", get(|| async { "[]" }))
        .route("/v1/profiles", get(|| async { "[]" }));
    let svc = r.router(app);
    (r, svc, dir)
}

async fn call(
    svc: &Router,
    from: &str,
    method: &str,
    path: &str,
    token: Option<&str>,
    body: Option<serde_json::Value>,
) -> (StatusCode, String) {
    let mut req = Request::builder().method(method).uri(path);
    if let Some(t) = token {
        req = req.header("authorization", format!("Bearer {t}"));
    }
    let mut req = match body {
        Some(b) => req
            .header("content-type", "application/json")
            .body(Body::from(b.to_string()))
            .unwrap(),
        None => req.body(Body::empty()).unwrap(),
    };
    let addr: SocketAddr = format!("{from}:50000").parse().unwrap();
    req.extensions_mut().insert(ConnectInfo(addr));
    let res = svc.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20)
        .await
        .unwrap();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}

#[tokio::test]
async fn pairs_then_uses_the_token() {
    let (r, svc, dir) = setup();
    // No token yet.
    let (s, _) = call(&svc, "100.64.0.2", "GET", "/v1/mates", None, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    let view = r.start_pairing().unwrap();
    let p = view.pairing.unwrap();
    assert!(p
        .url
        .starts_with("ttyl://pair?host=mac.tail1.ts.net&ip=100.64.0.1&port=37130&code="));
    assert!(p.qr_svg.contains("<svg"));

    let (s, body) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/pair",
        None,
        Some(serde_json::json!({ "code": p.code.to_lowercase(), "name": "Lucas's iPhone" })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let resp: PairResponse = serde_json::from_str(&body).unwrap();
    assert_eq!(resp.host, "Lucas's Mac");

    // The code is used up.
    let (s, _) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/pair",
        None,
        Some(serde_json::json!({ "code": p.code, "name": "again" })),
    )
    .await;
    assert_eq!(s, StatusCode::GONE);

    let t = Some(resp.token.as_str());
    let (s, body) = call(&svc, "100.64.0.2", "GET", "/v1/mates", t, None).await;
    assert_eq!((s, body.as_str()), (StatusCode::OK, "[]"));
    // Setup routes stay on the Mac.
    let (s, _) = call(&svc, "100.64.0.2", "GET", "/v1/profiles", t, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // A wrong token.
    let (s, _) = call(&svc, "100.64.0.2", "GET", "/v1/mates", Some("nope"), None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // Saved without the token itself, and survives a restart.
    let saved = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
    assert!(!saved.contains(&resp.token));
    assert!(saved.contains("Lucas's iPhone"));
    let (tx, _) = broadcast::channel(16);
    let again = Remote::new(dir.path(), "x".into(), Arc::new(Fake), tx);
    assert_eq!(again.view().devices.len(), 1);
    assert!(again.view().enabled);

    // Removing the device locks it out.
    let auth = r.authenticate(&resp.token).unwrap();
    r.remove_device(&resp.device_id).unwrap();
    assert!(*auth.revoked.borrow());
    let (s, _) = call(&svc, "100.64.0.2", "GET", "/v1/mates", t, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_phone_can_unpair_itself() {
    let (r, svc, _dir) = setup();
    let code = r.start_pairing().unwrap().pairing.unwrap().code;
    let (_, body) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/pair",
        None,
        Some(serde_json::json!({ "code": code, "name": "phone" })),
    )
    .await;
    let resp: PairResponse = serde_json::from_str(&body).unwrap();
    let t = Some(resp.token.as_str());
    let (s, _) = call(&svc, "100.64.0.2", "DELETE", "/v1/pair", t, None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert!(r.view().devices.is_empty());
    let (s, _) = call(&svc, "100.64.0.2", "GET", "/v1/mates", t, None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn other_accounts_tags_and_non_tailnet_are_refused() {
    let (r, svc, _dir) = setup();
    let code = r.start_pairing().unwrap().pairing.unwrap().code;
    for from in ["100.64.0.3", "100.64.0.4", "192.168.1.5", "100.64.0.9"] {
        let (s, _) = call(
            &svc,
            from,
            "POST",
            "/v1/pair",
            None,
            Some(serde_json::json!({ "code": code, "name": "x" })),
        )
        .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{from}");
    }
    assert!(r.view().devices.is_empty());
}

#[tokio::test]
async fn wrong_codes_close_the_pairing() {
    let (r, svc, _dir) = setup();
    r.start_pairing().unwrap();
    for _ in 0..PAIRING_TRIES {
        let (s, _) = call(
            &svc,
            "100.64.0.2",
            "POST",
            "/v1/pair",
            None,
            Some(serde_json::json!({ "code": "WRONGONE", "name": "x" })),
        )
        .await;
        assert_eq!(s, StatusCode::FORBIDDEN);
    }
    assert!(r.view().pairing.is_none());
}

#[test]
fn pairing_needs_it_on() {
    let dir = tempfile::tempdir().unwrap();
    let (tx, _) = broadcast::channel(16);
    let r = Remote::new(dir.path(), "m".into(), Arc::new(Fake), tx);
    assert!(r.start_pairing().is_err());
}

#[test]
fn allowlist() {
    assert!(allowed(&Method::GET, "/v1/stream?since=3"));
    assert!(allowed(&Method::POST, "/v1/approvals/a1"));
    assert!(allowed(&Method::POST, "/v1/mates/m1/stop"));
    assert!(allowed(&Method::GET, "/v1/mates/m1/messages"));
    assert!(allowed(&Method::GET, "/v1/mates/m1/turns"));
    assert!(allowed(&Method::PATCH, "/v1/mates/m1"));
    assert!(allowed(&Method::DELETE, "/v1/pair"));
    assert!(allowed(&Method::GET, "/v1/files/f1"));
    assert!(allowed(&Method::GET, "/v1/messages/x1/attachments/0"));
    assert!(allowed(&Method::POST, "/v1/uploads"));
    assert!(!allowed(&Method::GET, "/v1/uploads"));
    assert!(allowed(&Method::GET, "/v1/artifacts?workspace=2&mate=c1"));
    assert!(allowed(&Method::GET, "/v1/artifacts/a1"));
    assert!(allowed(&Method::GET, "/v1/artifacts/a1/v/3/raw"));
    assert!(allowed(
        &Method::GET,
        "/v1/artifacts/a1/changes?from=1&to=2"
    ));
    assert!(allowed(&Method::POST, "/v1/artifacts/a1/restore"));
    assert!(!allowed(&Method::POST, "/v1/artifacts/a1/changes"));
    assert!(!allowed(&Method::DELETE, "/v1/artifacts/a1"));
    assert!(!allowed(&Method::GET, "/v1/artifacts/a1/v/3"));
    assert!(!allowed(&Method::POST, "/v1/previews"));
    assert!(!allowed(&Method::DELETE, "/v1/mates/m1"));
    assert!(!allowed(&Method::POST, "/v1/mates"));
    assert!(!allowed(&Method::GET, "/v1/integrations/x/headers"));
    assert!(!allowed(&Method::GET, "/v1/integrations/x/launch"));
    assert!(!allowed(&Method::POST, "/v1/custom-apps"));
    assert!(!allowed(&Method::POST, "/v1/github/clone"));
    assert!(!allowed(&Method::POST, "/v1/plugins"));
    assert!(!allowed(&Method::GET, "/v1/remote"));
    assert!(!allowed(&Method::POST, "/v1/remote/pair"));
}

#[test]
fn a_phone_reads_the_macs_appearance_but_never_sets_it() {
    assert!(allowed(&Method::GET, "/v1/appearance"));
    assert!(!allowed(&Method::PUT, "/v1/appearance"));
    assert!(!allowed(&Method::GET, "/v1/appearance/theme"));
}

#[test]
fn a_phone_never_presses_the_macs_global_keys() {
    assert!(!allowed(&Method::POST, "/v1/app/action"));
}

#[test]
fn a_phone_reads_the_agents_and_nothing_beside() {
    assert!(allowed(&Method::GET, "/v1/agents"));
    assert!(!allowed(&Method::POST, "/v1/agents"));
    assert!(!allowed(&Method::DELETE, "/v1/agents"));
    assert!(!allowed(&Method::GET, "/v1/agents/claude"));
    assert!(!allowed(&Method::GET, "/v1/plugins"));
    assert!(!allowed(&Method::GET, "/v1/skills"));
    assert!(!allowed(&Method::GET, "/v1/profiles"));
}

#[test]
fn a_phone_reaches_a_pages_grants_state_and_message() {
    for (m, path) in [
        (Method::PUT, "/v1/artifacts/a1/grants/message"),
        (Method::PUT, "/v1/artifacts/a1/grants/state"),
        (Method::DELETE, "/v1/artifacts/a1/grants/message"),
        (Method::DELETE, "/v1/artifacts/a1/grants/state"),
        (Method::GET, "/v1/artifacts/a1/state"),
        (Method::PUT, "/v1/artifacts/a1/state"),
        (Method::POST, "/v1/artifacts/a1/message"),
    ] {
        assert!(allowed(&m, path), "{m} {path}");
    }
    // Nothing next to them: no other grant, verb or path.
    for (m, path) in [
        (Method::POST, "/v1/artifacts/a1/grants/message"),
        (Method::GET, "/v1/artifacts/a1/grants/state"),
        (Method::PUT, "/v1/artifacts/a1/grants/tools"),
        (Method::PUT, "/v1/artifacts/a1/grants"),
        (Method::PUT, "/v1/artifacts/a1/grants/state/x"),
        (Method::DELETE, "/v1/artifacts/a1/state"),
        (Method::POST, "/v1/artifacts/a1/state"),
        (Method::GET, "/v1/artifacts/a1/message"),
        (Method::PUT, "/v1/artifacts/a1/message"),
        (Method::POST, "/v1/artifacts/a1/messages"),
        (Method::POST, "/v1/artifacts/a1/v/1/message"),
    ] {
        assert!(!allowed(&m, path), "{m} {path}");
    }
}

/// The phone asks a project, then undoes, reassigns or accepts where the
/// message went, and moves a session or a run (docs/PROJECTS-PHASE-4.md, 4.9).
#[test]
fn a_phone_reaches_routes_sessions_and_runs() {
    for (m, path) in [
        (Method::GET, "/v1/routes/proposed"),
        (Method::GET, "/v1/routes/asking"),
        (Method::GET, "/v1/router"),
        (Method::POST, "/v1/routes/rt_1/undo"),
        (Method::POST, "/v1/routes/rt_1/reassign"),
        (Method::POST, "/v1/routes/rt_1/accept"),
        (Method::GET, "/v1/mates/m1/sessions"),
        (Method::POST, "/v1/sessions/se_1/reassign"),
        (Method::GET, "/v1/runs?limit=10"),
        (Method::POST, "/v1/runs/run_1/reassign"),
    ] {
        assert!(allowed(&m, path), "{m} {path}");
    }
    // Nothing next to them: changing the router's setting, starting a
    // session, and other verbs stay on the Mac.
    for (m, path) in [
        (Method::PATCH, "/v1/router"),
        (Method::POST, "/v1/routes/asking"),
        (Method::GET, "/v1/routes/rt_1/undo"),
        (Method::POST, "/v1/routes/proposed"),
        (Method::POST, "/v1/routes/rt_1/delete"),
        (Method::DELETE, "/v1/routes/rt_1"),
        (Method::POST, "/v1/mates/m1/sessions"),
        (Method::GET, "/v1/sessions/settled"),
        (Method::GET, "/v1/sessions/se_1/reassign"),
        (Method::POST, "/v1/runs"),
        (Method::GET, "/v1/runs/run_1/reassign"),
    ] {
        assert!(!allowed(&m, path), "{m} {path}");
    }
}

/// The phone reads a project's backlog and sessions, picks one up, clears
/// and resumes (docs/PROJECTS-PHASE-6.md, 6.5).
#[test]
fn a_phone_reaches_a_projects_sessions_pickup_clear_and_resume() {
    for (m, path) in [
        (
            Method::GET,
            "/v1/workspaces/2/sessions?state=backlog&limit=50",
        ),
        (Method::POST, "/v1/sessions/se_1/pickup"),
        (Method::POST, "/v1/mates/m1/clear"),
        (Method::POST, "/v1/mates/m1/sessions/se_1/resume"),
    ] {
        assert!(allowed(&m, path), "{m} {path}");
    }
    // Their neighbours stay on the Mac: importing, a project's setup, and
    // other verbs on the same paths.
    for (m, path) in [
        (Method::POST, "/v1/import"),
        (Method::GET, "/v1/import/candidates"),
        (Method::POST, "/v1/workspaces/2/sessions"),
        (Method::POST, "/v1/workspaces/2/roster"),
        (Method::GET, "/v1/workspaces/2/memory"),
        (Method::POST, "/v1/workspaces/2/memory-pass"),
        (Method::GET, "/v1/workspaces/2"),
        (Method::GET, "/v1/sessions/se_1/pickup"),
        (Method::GET, "/v1/mates/m1/clear"),
        (Method::GET, "/v1/mates/m1/sessions/se_1/resume"),
        (Method::POST, "/v1/mates/m1/sessions/se_1"),
    ] {
        assert!(!allowed(&m, path), "{m} {path}");
    }
}

#[tokio::test]
async fn a_paired_phone_gets_through_to_routes_sessions_and_runs() {
    let (r, _, _dir) = setup();
    let app = Router::new()
        .route("/v1/routes/proposed", get(|| async { "proposals" }))
        .route(
            "/v1/routes/{id}/undo",
            axum::routing::post(|| async { "undone" }),
        )
        .route(
            "/v1/routes/{id}/reassign",
            axum::routing::post(|| async { "reassigned" }),
        )
        .route(
            "/v1/routes/{id}/accept",
            axum::routing::post(|| async { "accepted" }),
        )
        .route("/v1/mates/{id}/sessions", get(|| async { "sessions" }))
        .route(
            "/v1/sessions/{id}/reassign",
            axum::routing::post(|| async { "moved" }),
        )
        .route("/v1/runs", get(|| async { "runs" }))
        .route(
            "/v1/runs/{id}/reassign",
            axum::routing::post(|| async { "run moved" }),
        )
        .route("/v1/routes/asking", get(|| async { "asking" }))
        .route(
            "/v1/router",
            get(|| async { "router" }).patch(|| async { "changed" }),
        );
    let svc = r.router(app);
    let code = r.start_pairing().unwrap().pairing.unwrap().code;
    let (_, body) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/pair",
        None,
        Some(serde_json::json!({ "code": code, "name": "phone" })),
    )
    .await;
    let token: PairResponse = serde_json::from_str(&body).unwrap();
    let t = Some(token.token.as_str());
    for (m, path, said) in [
        ("GET", "/v1/routes/proposed", "proposals"),
        ("POST", "/v1/routes/rt_1/undo", "undone"),
        ("POST", "/v1/routes/rt_1/reassign", "reassigned"),
        ("POST", "/v1/routes/rt_1/accept", "accepted"),
        ("GET", "/v1/mates/m1/sessions", "sessions"),
        ("POST", "/v1/sessions/se_1/reassign", "moved"),
        ("GET", "/v1/runs?limit=10", "runs"),
        ("POST", "/v1/runs/run_1/reassign", "run moved"),
        ("GET", "/v1/routes/asking", "asking"),
        ("GET", "/v1/router", "router"),
    ] {
        let (s, body) = call(&svc, "100.64.0.2", m, path, t, None).await;
        assert_eq!((s, body.as_str()), (StatusCode::OK, said), "{m} {path}");
    }
    let (s, _) = call(&svc, "100.64.0.2", "PATCH", "/v1/router", t, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    let (s, _) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/routes/rt_1/undo",
        None,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_paired_phone_gets_through_to_a_pages_routes() {
    let (r, _, _dir) = setup();
    let app = Router::new()
        .route(
            "/v1/artifacts/{id}/grants/{grant}",
            axum::routing::put(|| async { "granted" }).delete(|| async { "revoked" }),
        )
        .route(
            "/v1/artifacts/{id}/state",
            get(|| async { "state" }).put(|| async { "set" }),
        )
        .route(
            "/v1/artifacts/{id}/message",
            axum::routing::post(|| async { "sent" }),
        )
        .route("/v1/previews", axum::routing::post(|| async { "preview" }));
    let svc = r.router(app);
    let code = r.start_pairing().unwrap().pairing.unwrap().code;
    let (_, body) = call(
        &svc,
        "100.64.0.2",
        "POST",
        "/v1/pair",
        None,
        Some(serde_json::json!({ "code": code, "name": "phone" })),
    )
    .await;
    let token: PairResponse = serde_json::from_str(&body).unwrap();
    let t = Some(token.token.as_str());
    for (m, path, said) in [
        ("PUT", "/v1/artifacts/a1/grants/state", "granted"),
        ("DELETE", "/v1/artifacts/a1/grants/message", "revoked"),
        ("GET", "/v1/artifacts/a1/state", "state"),
        ("PUT", "/v1/artifacts/a1/state", "set"),
        ("POST", "/v1/artifacts/a1/message", "sent"),
    ] {
        let (s, body) = call(&svc, "100.64.0.2", m, path, t, None).await;
        assert_eq!((s, body.as_str()), (StatusCode::OK, said), "{m} {path}");
    }
    let (s, _) = call(&svc, "100.64.0.2", "POST", "/v1/previews", t, None).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // Without a token, none of them.
    let (s, _) = call(
        &svc,
        "100.64.0.2",
        "PUT",
        "/v1/artifacts/a1/state",
        None,
        None,
    )
    .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[test]
fn tailnet_ranges() {
    assert!(is_tailnet_ip("100.64.0.1".parse().unwrap()));
    assert!(is_tailnet_ip("100.127.255.1".parse().unwrap()));
    assert!(!is_tailnet_ip("100.128.0.1".parse().unwrap()));
    assert!(!is_tailnet_ip("10.0.0.1".parse().unwrap()));
    assert!(is_tailnet_ip("fd7a:115c:a1e0::1".parse().unwrap()));
    assert!(!is_tailnet_ip("::1".parse().unwrap()));
}

#[test]
fn parses_tailscale_json() {
    let status = serde_json::json!({
        "BackendState": "Running",
        "Self": { "DNSName": "mac.tail1.ts.net.", "TailscaleIPs": ["100.64.0.1", "fd7a:115c:a1e0::1"], "UserID": 7 },
        "User": { "7": { "LoginName": "lucas@example.com" } }
    });
    let n = parse_status(&status).unwrap();
    assert_eq!(n.dns_name, "mac.tail1.ts.net");
    assert_eq!(n.ips.len(), 2);
    assert_eq!(n.login, "lucas@example.com");
    assert!(
        parse_status(&serde_json::json!({ "BackendState": "NeedsLogin" }))
            .unwrap_err()
            .contains("sign in")
    );
    let who = serde_json::json!({
        "Node": { "Tags": ["tag:ci"] },
        "UserProfile": { "ID": 7, "LoginName": "tagged-devices" }
    });
    let p = parse_whois(&who).unwrap();
    assert_eq!(p.tags, vec!["tag:ci"]);
}

#[test]
fn cli_errors_read_as_something_to_do() {
    // Homebrew's command line with its daemon never started.
    assert_eq!(
        explain_cli_error(
            "failed to connect to local Tailscale service; is Tailscale running?\n\
             Failed to connect to local Tailscale daemon for /localapi/v0/status; not running? \
             Error: dial unix /var/run/tailscaled.socket: connect: no such file or directory\n"
        ),
        "Tailscale isn't running on this Mac."
    );
    assert!(explain_cli_error("Access denied: status access denied").contains("--operator"));
    assert_eq!(explain_cli_error(""), "Tailscale didn't answer.");
    assert_eq!(
        explain_cli_error("something new\nmore"),
        "Tailscale said: something new"
    );
}
