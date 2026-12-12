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

    let view = r.start_pairing(DeviceKind::Phone).unwrap();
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
    let code = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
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
    let code = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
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
    r.start_pairing(DeviceKind::Phone).unwrap();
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
    assert!(r.start_pairing(DeviceKind::Phone).is_err());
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
    let code = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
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
    let code = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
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

// ---- hosts (docs/HOSTS.md, "Pairing a host") -------------------------------

async fn pair_as(svc: &Router, code: &str, kind: Option<&str>) -> (StatusCode, String) {
    let mut body = serde_json::json!({ "code": code, "name": "hub" });
    if let Some(k) = kind {
        body["kind"] = k.into();
    }
    call(svc, "100.64.0.2", "POST", "/v1/pair", None, Some(body)).await
}

#[tokio::test]
async fn a_host_pairs_with_its_own_code_and_gets_the_host_routes() {
    let (r, _, _dir) = setup();
    let app = Router::new()
        .route("/v1/host", get(|| async { "host" }))
        .route("/v1/mates", axum::routing::post(|| async { "created" }))
        .route(
            "/v1/terms/{id}/input",
            axum::routing::post(|| async { "typed" }),
        )
        .route("/v1/profiles", get(|| async { "[]" }))
        .route("/v1/remote/pair", axum::routing::post(|| async { "code" }));
    let svc = r.router(app);

    let view = r.start_pairing(DeviceKind::Host).unwrap();
    // A host code sits apart from the phone's, and isn't a QR.
    assert!(view.pairing.is_none());
    let p = view.host_pairing.unwrap();
    assert!(p.url.ends_with("&kind=host"));
    assert!(p.qr_svg.is_empty());

    let (s, body) = pair_as(&svc, &p.code, Some("host")).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let resp: PairResponse = serde_json::from_str(&body).unwrap();
    assert_eq!(resp.kind, DeviceKind::Host);
    assert_eq!(r.view().devices[0].kind, DeviceKind::Host);
    assert!(r.view().host_pairing.is_none());

    let t = Some(resp.token.as_str());
    for (m, path, said) in [
        ("GET", "/v1/host", "host"),
        ("POST", "/v1/mates", "created"),
        ("POST", "/v1/terms/t1/input", "typed"),
    ] {
        let (s, body) = call(&svc, "100.64.0.2", m, path, t, None).await;
        assert_eq!((s, body.as_str()), (StatusCode::OK, said), "{m} {path}");
    }
    for (m, path) in [("GET", "/v1/profiles"), ("POST", "/v1/remote/pair")] {
        let (s, _) = call(&svc, "100.64.0.2", m, path, t, None).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{m} {path}");
    }

    // Saved as a host across a restart.
    let (tx, _) = broadcast::channel(16);
    let again = Remote::new(_dir.path(), "x".into(), Arc::new(Fake), tx);
    assert_eq!(again.view().devices[0].kind, DeviceKind::Host);
}

#[tokio::test]
async fn a_phone_never_gets_the_host_routes() {
    let (r, _, _dir) = setup();
    let app = Router::new()
        .route("/v1/host", get(|| async { "host" }))
        .route("/v1/mates", axum::routing::post(|| async { "created" }));
    let svc = r.router(app);
    let code = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
    let (_, body) = pair_as(&svc, &code, None).await;
    let resp: PairResponse = serde_json::from_str(&body).unwrap();
    assert_eq!(resp.kind, DeviceKind::Phone);
    let t = Some(resp.token.as_str());
    for (m, path) in [("GET", "/v1/host"), ("POST", "/v1/mates")] {
        let (s, _) = call(&svc, "100.64.0.2", m, path, t, None).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{m} {path}");
    }
}

#[tokio::test]
async fn phone_and_host_codes_live_side_by_side() {
    let (r, svc, _dir) = setup();
    let phone = r
        .start_pairing(DeviceKind::Phone)
        .unwrap()
        .pairing
        .unwrap()
        .code;
    let host = r
        .start_pairing(DeviceKind::Host)
        .unwrap()
        .host_pairing
        .unwrap()
        .code;
    let v = r.view();
    assert!(v.pairing.is_some() && v.host_pairing.is_some());

    // A phone sending the host's code is turned away, and the code stays.
    let (s, _) = pair_as(&svc, &host, Some("phone")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    // The host's code pairs a host, with the code typed as printed.
    let typed = format!("{}-{}", &host[..4], &host[4..]).to_lowercase();
    let (s, body) = pair_as(&svc, &typed, None).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let resp: PairResponse = serde_json::from_str(&body).unwrap();
    assert_eq!(resp.kind, DeviceKind::Host);
    // The phone's code is untouched.
    assert_eq!(r.view().pairing.unwrap().code, phone);
    let (s, body) = pair_as(&svc, &phone, None).await;
    assert_eq!(s, StatusCode::OK, "{body}");

    // Cancelling one leaves the other.
    r.start_pairing(DeviceKind::Phone).unwrap();
    r.start_pairing(DeviceKind::Host).unwrap();
    let v = r.cancel_pairing(DeviceKind::Host);
    assert!(v.host_pairing.is_none() && v.pairing.is_some());
    // Turning tailnet access off closes both.
    r.start_pairing(DeviceKind::Host).unwrap();
    let v = r.set_enabled(false);
    assert!(v.host_pairing.is_none() && v.pairing.is_none());
}

#[tokio::test]
async fn a_host_with_no_code_open_is_told_where_to_get_one() {
    let (_r, svc, _dir) = setup();
    let (s, body) = pair_as(&svc, "ABCDEFGH", Some("host")).await;
    assert_eq!(s, StatusCode::GONE);
    assert!(body.contains("ttyl host pair"), "{body}");
}

#[tokio::test]
async fn hosts_on_other_accounts_or_tagged_are_refused() {
    let (r, svc, _dir) = setup();
    let code = r
        .start_pairing(DeviceKind::Host)
        .unwrap()
        .host_pairing
        .unwrap()
        .code;
    for from in ["100.64.0.3", "100.64.0.4", "192.168.1.5"] {
        let (s, _) = call(
            &svc,
            from,
            "POST",
            "/v1/pair",
            None,
            Some(serde_json::json!({ "code": code, "name": "hub", "kind": "host" })),
        )
        .await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{from}");
    }
    assert!(r.view().devices.is_empty());
}

#[tokio::test]
async fn wrong_codes_close_a_host_code_too() {
    let (r, svc, _dir) = setup();
    r.start_pairing(DeviceKind::Host).unwrap();
    for _ in 0..PAIRING_TRIES {
        let (s, _) = pair_as(&svc, "WRONGONE", Some("host")).await;
        assert_eq!(s, StatusCode::FORBIDDEN);
    }
    assert!(r.view().host_pairing.is_none());
}

#[test]
fn host_pairing_needs_it_on() {
    let dir = tempfile::tempdir().unwrap();
    let (tx, _) = broadcast::channel(16);
    let r = Remote::new(dir.path(), "m".into(), Arc::new(Fake), tx);
    assert!(r
        .start_pairing(DeviceKind::Host)
        .unwrap_err()
        .contains("tailnet"));
}

#[test]
fn host_allowlist() {
    for (m, path) in [
        (Method::GET, "/v1/host"),
        (Method::GET, "/v1/version"),
        // Everything a phone may.
        (Method::GET, "/v1/mates"),
        (Method::GET, "/v1/stream?epoch=e&since=4"),
        (Method::POST, "/v1/messages"),
        (Method::DELETE, "/v1/pair"),
        // Mates.
        (Method::POST, "/v1/mates"),
        (Method::GET, "/v1/archived"),
        (Method::POST, "/v1/mates/m1/archive"),
        (Method::POST, "/v1/mates/m1/reopen"),
        (Method::POST, "/v1/mates/m1/branch"),
        (Method::POST, "/v1/mates/m1/helpers"),
        (Method::POST, "/v1/mates/m1/wake"),
        (Method::GET, "/v1/mates/m1/set"),
        (Method::GET, "/v1/mates/m1/memory"),
        (Method::GET, "/v1/mates/m1/subagents"),
        (Method::POST, "/v1/mates/m1/subagents/t1/stop"),
        (Method::POST, "/v1/mates/m1/queue/q1/steer"),
        (Method::GET, "/v1/mates/m1/steps/s1/output"),
        // Terminals.
        (Method::GET, "/v1/mates/m1/terms"),
        (Method::POST, "/v1/mates/m1/terms"),
        (Method::POST, "/v1/terms/t1/input"),
        (Method::POST, "/v1/terms/t1/resize"),
        (Method::GET, "/v1/terms/t1/io"),
        (Method::DELETE, "/v1/terms/t1"),
        // Workspaces, files, previews.
        (Method::GET, "/v1/workspaces"),
        (Method::GET, "/v1/workspaces/2"),
        (Method::GET, "/v1/workspaces/2/team"),
        (Method::GET, "/v1/workspaces/2/browser"),
        (Method::GET, "/v1/files/f1"),
        (Method::POST, "/v1/previews"),
        // The hub's workspace, placed here (docs/HOSTS.md, phase 5).
        (Method::POST, "/v1/workspaces/place"),
        // Moving a mate (docs/HOSTS.md, phase 8).
        (Method::POST, "/v1/mates/m1/export"),
        (Method::POST, "/v1/mates/receive"),
        (Method::POST, "/v1/mates/m1/move"),
    ] {
        assert!(allowed_for(DeviceKind::Host, &m, path), "{m} {path}");
    }
    // A phone can't make workspaces or export/receive mates directly.
    assert!(!allowed_for(
        DeviceKind::Phone,
        &Method::POST,
        "/v1/workspaces/place"
    ));
    assert!(!allowed_for(
        DeviceKind::Phone,
        &Method::POST,
        "/v1/mates/m1/export"
    ));
    assert!(!allowed_for(
        DeviceKind::Phone,
        &Method::POST,
        "/v1/mates/receive"
    ));
    // Never setup, secrets, tokens or pairing.
    for (m, path) in [
        // Setup: profiles (and their keys and .env), integrations,
        // plugins, skills, routines, GitHub, workspace setup, the Mac's
        // settings and global keys.
        (Method::GET, "/v1/profiles"),
        (Method::POST, "/v1/profiles"),
        (Method::PATCH, "/v1/profiles/code"),
        (Method::PUT, "/v1/profiles/code/key"),
        (Method::GET, "/v1/integrations"),
        (Method::POST, "/v1/integrations/linear/connect"),
        (Method::GET, "/v1/integrations/x/headers"),
        (Method::GET, "/v1/integrations/x/launch"),
        (Method::POST, "/v1/custom-apps"),
        (Method::POST, "/v1/plugins"),
        (Method::GET, "/v1/skills"),
        (Method::POST, "/v1/routines"),
        (Method::GET, "/v1/github"),
        (Method::POST, "/v1/github/login"),
        (Method::POST, "/v1/github/clone"),
        (Method::POST, "/v1/workspaces"),
        (Method::PUT, "/v1/workspaces/2"),
        (Method::PATCH, "/v1/workspaces/2"),
        (Method::DELETE, "/v1/workspaces/2"),
        (Method::POST, "/v1/workspaces/2/team"),
        (Method::PUT, "/v1/defaults"),
        (Method::PUT, "/v1/appearance"),
        (Method::POST, "/v1/app/action"),
        (Method::POST, "/v1/import"),
        // Pairing other devices and the remote settings.
        (Method::GET, "/v1/remote"),
        (Method::PUT, "/v1/remote"),
        (Method::POST, "/v1/remote/pair"),
        (Method::DELETE, "/v1/remote/pair"),
        (Method::DELETE, "/v1/remote/devices/dev_1"),
        // Nothing beside the host's own routes.
        (Method::POST, "/v1/host"),
        (Method::GET, "/v1/host/x"),
        (Method::DELETE, "/v1/mates/m1"),
        (Method::POST, "/v1/terms/t1/io"),
    ] {
        assert!(!allowed_for(DeviceKind::Host, &m, path), "{m} {path}");
    }
    // The phone keeps its own list.
    assert!(!allowed_for(DeviceKind::Phone, &Method::GET, "/v1/host"));
    assert!(!allowed_for(DeviceKind::Phone, &Method::POST, "/v1/mates"));
    assert!(!allowed_for(
        DeviceKind::Phone,
        &Method::POST,
        "/v1/previews"
    ));
}

#[test]
fn devices_saved_before_hosts_are_phones() {
    let d: Device = serde_json::from_value(serde_json::json!({
        "id": "dev_1", "name": "Phone", "login": "l", "token_sha256": "ab", "created_at": 1
    }))
    .unwrap();
    assert_eq!(d.kind, DeviceKind::Phone);
}
