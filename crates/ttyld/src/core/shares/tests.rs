use super::*;
use crate::engine::ManualEngine;
use crate::secrets::{MemoryStore, SecretStore};
use axum::body::Bytes;
use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::put;
use axum::Router;
use std::sync::atomic::{AtomicBool, Ordering};
use ttyl_api::api::{CreateMate, ErrorBody};

const TOKEN: &str = "gho-test-owner";

/// One stored share in the fake service.
#[derive(Clone)]
struct Stored {
    bytes: Vec<u8>,
    content_type: String,
    query: HashMap<String, String>,
}

#[derive(Default)]
struct FakeState {
    shares: Mutex<HashMap<String, Stored>>,
    next: Mutex<u32>,
    /// Answers 503 to everything while set.
    down: AtomicBool,
}

type Fake = Arc<FakeState>;

fn authorized(headers: &HeaderMap) -> bool {
    headers.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {TOKEN}"))
}

async fn fake_put(
    State(s): State<Fake>,
    slug: Option<UrlPath<String>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if s.down.load(Ordering::SeqCst) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !authorized(&headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut shares = s.shares.lock().unwrap();
    let slug = match slug {
        Some(UrlPath(slug)) if !shares.contains_key(&slug) => {
            return StatusCode::NOT_FOUND.into_response()
        }
        Some(UrlPath(slug)) => slug,
        None => {
            let mut n = s.next.lock().unwrap();
            *n += 1;
            format!("slug{n:04}")
        }
    };
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    shares.insert(
        slug.clone(),
        Stored {
            bytes: body.to_vec(),
            content_type,
            query,
        },
    );
    axum::Json(serde_json::json!({
        "slug": slug,
        "url": format!("https://content.example/{slug}"),
    }))
    .into_response()
}

async fn fake_delete(
    State(s): State<Fake>,
    UrlPath(slug): UrlPath<String>,
    headers: HeaderMap,
) -> StatusCode {
    if s.down.load(Ordering::SeqCst) {
        return StatusCode::SERVICE_UNAVAILABLE;
    }
    if !authorized(&headers) {
        return StatusCode::UNAUTHORIZED;
    }
    match s.shares.lock().unwrap().remove(&slug) {
        Some(_) => StatusCode::NO_CONTENT,
        None => StatusCode::NOT_FOUND,
    }
}

/// A share service speaking C0's API, keeping shares in memory.
async fn fake_service() -> (String, Fake) {
    let state = Fake::default();
    let app = Router::new()
        .route("/v1/shares", put(|s, q, h, b| fake_put(s, None, q, h, b)))
        .route(
            "/v1/shares/{slug}",
            put(|s, p, q, h, b| fake_put(s, Some(p), q, h, b)).delete(fake_delete),
        )
        .with_state(Arc::clone(&state));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (base, state)
}

struct Fixture {
    core: Arc<Core>,
    fake: Fake,
    store: Arc<MemoryStore>,
    _dir: tempfile::TempDir,
}

/// A core with the fake share service and a GitHub sign-in, signed in
/// when `signed_in`.
async fn fixture(signed_in: bool) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let core = Core::new(
        Config {
            data_dir: dir.path().join("data"),
            profiles_dir: dir.path().join("profiles"),
            channel_command: vec!["bun".into(), "channel.ts".into()],
        },
        Arc::new(ManualEngine),
        crate::db::open_memory().unwrap(),
    )
    .unwrap();
    let (base, fake) = fake_service().await;
    core.set_share(Arc::new(ShareService::new(&base).unwrap()));
    let store = Arc::new(MemoryStore::default());
    if signed_in {
        sign_in(&store, TOKEN);
    }
    core.set_github(crate::github::Github::new(
        crate::github::GithubConfig {
            client_id: Some("Iv1.test".into()),
            app_slug: None,
            web: "http://127.0.0.1:1".into(),
            api: "http://127.0.0.1:1".into(),
            clone_base: "http://127.0.0.1:1".into(),
            clone_root: dir.path().join("repos"),
        },
        Arc::clone(&store) as Arc<dyn SecretStore>,
        core.event_sender(),
    ));
    Fixture {
        core,
        fake,
        store,
        _dir: dir,
    }
}

fn sign_in(store: &MemoryStore, token: &str) {
    store
        .set(
            "github:owner",
            &serde_json::json!({ "access_token": token, "login": "tester" }).to_string(),
        )
        .unwrap();
}

/// The meal plan, published twice. Returns its id.
fn meal_plan(core: &Core) -> String {
    let mate = core.create(CreateMate::default()).unwrap();
    let path = Path::new("/work/meal-plan.md");
    core.publish_artifact(&mate.id, path, b"# Meals v1", None)
        .unwrap();
    let (id, n) = core
        .publish_artifact(&mate.id, path, b"# Meals v2", None)
        .unwrap();
    assert_eq!(n, 2);
    id
}

async fn call(core: &Arc<Core>, method: &str, uri: &str, json: &str) -> (StatusCode, Vec<u8>) {
    use tower::ServiceExt;
    let req = axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(json.to_owned()))
        .unwrap();
    let res = crate::api::router(core.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let body = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, body.to_vec())
}

async fn share(core: &Arc<Core>, id: &str, json: &str) -> ArtifactShare {
    let (status, body) = call(core, "POST", &format!("/v1/artifacts/{id}/share"), json).await;
    assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

async fn view(core: &Arc<Core>, id: &str) -> (StatusCode, Option<ArtifactView>) {
    let (status, body) = call(core, "GET", &format!("/v1/artifacts/{id}"), "").await;
    (status, serde_json::from_slice(&body).ok())
}

fn served(fake: &Fake, slug: &str) -> Option<Stored> {
    fake.shares.lock().unwrap().get(slug).cloned()
}

#[tokio::test]
async fn sharing_uploads_the_version_and_lists_the_link() {
    let f = fixture(true).await;
    let id = meal_plan(&f.core);

    let link = share(&f.core, &id, r#"{"version": 2, "theme": "dark"}"#).await;
    assert_eq!(link.version, 2);
    assert_eq!(link.url, format!("https://content.example/{}", link.slug));

    let stored = served(&f.fake, &link.slug).expect("uploaded");
    assert_eq!(stored.bytes, b"# Meals v2");
    assert_eq!(stored.content_type, "text/markdown; charset=utf-8");
    assert_eq!(stored.query["kind"], "doc");
    assert_eq!(stored.query["title"], "Meal plan");
    assert_eq!(stored.query["name"], "meal-plan.md");
    assert_eq!(stored.query["theme"], "dark");

    let (_, artifact) = view(&f.core, &id).await;
    assert_eq!(artifact.unwrap().shares, vec![link]);
}

#[tokio::test]
async fn sharing_again_keeps_the_link_or_moves_it_when_asked() {
    let f = fixture(true).await;
    let id = meal_plan(&f.core);
    let v2 = share(&f.core, &id, r#"{"version": 2}"#).await;

    // The same version again: the same link, nothing uploaded.
    assert_eq!(share(&f.core, &id, r#"{"version": 2}"#).await, v2);
    assert_eq!(f.fake.shares.lock().unwrap().len(), 1);

    // Another version without `replace`: a second link.
    let v1 = share(&f.core, &id, r#"{"version": 1}"#).await;
    assert_ne!(v1.slug, v2.slug);
    assert_eq!(served(&f.fake, &v1.slug).unwrap().bytes, b"# Meals v1");

    // A newer version, moving the v2 link to it.
    let mate = f.core.artifact(&id).unwrap().mate_id;
    f.core
        .publish_artifact(&mate, Path::new("/work/meal-plan.md"), b"# Meals v3", None)
        .unwrap();
    let body = format!(r#"{{"version": 3, "replace": "{}"}}"#, v2.slug);
    let moved = share(&f.core, &id, &body).await;
    assert_eq!((moved.slug.as_str(), moved.version), (v2.slug.as_str(), 3));
    assert_eq!(served(&f.fake, &v2.slug).unwrap().bytes, b"# Meals v3");

    let (_, artifact) = view(&f.core, &id).await;
    let versions: Vec<u32> = artifact.unwrap().shares.iter().map(|s| s.version).collect();
    assert_eq!(versions.len(), 2);
    assert!(versions.contains(&1) && versions.contains(&3));

    // Moving a link the artifact doesn't have.
    let (status, _) = call(
        &f.core,
        "POST",
        &format!("/v1/artifacts/{id}/share"),
        r#"{"version": 3, "replace": "nope"}"#,
    )
    .await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn unsharing_deletes_one_link_or_all() {
    let f = fixture(true).await;
    let id = meal_plan(&f.core);
    let v1 = share(&f.core, &id, r#"{"version": 1}"#).await;
    let v2 = share(&f.core, &id, r#"{"version": 2}"#).await;

    let uri = format!("/v1/artifacts/{id}/share?slug={}", v1.slug);
    assert_eq!(call(&f.core, "DELETE", &uri, "").await.0, 204);
    assert!(served(&f.fake, &v1.slug).is_none());
    assert_eq!(view(&f.core, &id).await.1.unwrap().shares, vec![v2.clone()]);
    // Already gone.
    assert_eq!(call(&f.core, "DELETE", &uri, "").await.0, 404);

    let all = format!("/v1/artifacts/{id}/share");
    assert_eq!(call(&f.core, "DELETE", &all, "").await.0, 204);
    assert!(served(&f.fake, &v2.slug).is_none());
    assert!(view(&f.core, &id).await.1.unwrap().shares.is_empty());

    // Nothing left to unshare needs neither the sign-in nor the service.
    f.store.delete("github:owner").unwrap();
    f.fake.down.store(true, Ordering::SeqCst);
    assert_eq!(call(&f.core, "DELETE", &all, "").await.0, 204);
}

#[tokio::test]
async fn a_link_deleted_on_the_service_counts_as_unshared() {
    let f = fixture(true).await;
    let id = meal_plan(&f.core);
    share(&f.core, &id, r#"{"version": 2}"#).await;
    f.fake.shares.lock().unwrap().clear();
    let all = format!("/v1/artifacts/{id}/share");
    assert_eq!(call(&f.core, "DELETE", &all, "").await.0, 204);
    assert!(view(&f.core, &id).await.1.unwrap().shares.is_empty());
}

#[tokio::test]
async fn deleting_an_artifact_unshares_it_first() {
    let f = fixture(true).await;
    let id = meal_plan(&f.core);
    let link = share(&f.core, &id, r#"{"version": 2}"#).await;
    let uri = format!("/v1/artifacts/{id}");

    // The service is down: nothing is deleted, the link stays listed.
    f.fake.down.store(true, Ordering::SeqCst);
    assert_eq!(call(&f.core, "DELETE", &uri, "").await.0, 503);
    let (status, artifact) = view(&f.core, &id).await;
    assert_eq!(status, 200);
    assert_eq!(artifact.unwrap().shares, vec![link.clone()]);

    // Back up: trying again finishes.
    f.fake.down.store(false, Ordering::SeqCst);
    assert_eq!(call(&f.core, "DELETE", &uri, "").await.0, 204);
    assert!(served(&f.fake, &link.slug).is_none());
    assert_eq!(view(&f.core, &id).await.0, 404);
}

#[tokio::test]
async fn deleting_an_unshared_artifact_needs_no_sign_in() {
    let f = fixture(false).await;
    let id = meal_plan(&f.core);
    f.fake.down.store(true, Ordering::SeqCst);
    let uri = format!("/v1/artifacts/{id}");
    assert_eq!(call(&f.core, "DELETE", &uri, "").await.0, 204);
}

#[tokio::test]
async fn sharing_needs_a_github_sign_in() {
    let f = fixture(false).await;
    let id = meal_plan(&f.core);
    let uri = format!("/v1/artifacts/{id}/share");

    let (status, body) = call(&f.core, "POST", &uri, r#"{"version": 2}"#).await;
    assert_eq!(status, 409);
    let err: ErrorBody = serde_json::from_slice(&body).unwrap();
    assert_eq!(err.reason.as_deref(), Some("github_sign_in"));
    assert!(err.error.contains("sign in to GitHub"), "{}", err.error);
    assert!(f.fake.shares.lock().unwrap().is_empty());

    // A token the service turns down asks for a sign-in too.
    sign_in(&f.store, "gho-revoked");
    let (status, body) = call(&f.core, "POST", &uri, r#"{"version": 2}"#).await;
    assert_eq!(status, 409);
    let err: ErrorBody = serde_json::from_slice(&body).unwrap();
    assert_eq!(err.reason.as_deref(), Some("github_sign_in"));

    // Other errors carry no reason.
    let (status, body) = call(&f.core, "POST", &uri, r#"{"version": 9}"#).await;
    assert_eq!(status, 404);
    let err: ErrorBody = serde_json::from_slice(&body).unwrap();
    assert_eq!(err.reason, None);
}

#[test]
fn the_phone_may_share_and_unshare() {
    use axum::http::Method;
    assert!(crate::remote::allowed(
        &Method::POST,
        "/v1/artifacts/a1/share"
    ));
    assert!(crate::remote::allowed(
        &Method::DELETE,
        "/v1/artifacts/a1/share?slug=x"
    ));
    assert!(!crate::remote::allowed(&Method::DELETE, "/v1/artifacts/a1"));
}
