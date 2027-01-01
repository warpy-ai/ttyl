//! The app API on ttyld's Unix socket. See docs/SPEC.md ("App API").

use std::sync::Arc;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use tokio::sync::broadcast::error::RecvError;
use ttyl_api::api::{
    AddComment, AnswerMemoryPass, Appearance, Defaults, EditArtifact, PatchRouter, ReassignRoute,
};
use ttyl_api::api::{
    AnswerApproval, AnswerMerge, ArtifactChanges, ArtifactGrant, ArtifactState, ClearMate,
    CloneRepo, ConnectIntegration, CreateMate, CreateProfile, CreateRoutine, ErrorBody, ExportMate,
    IntegrationApp, InviteMate, IssueState, LocaleView, MergeAction, MoveMate, PageMessage,
    PatchMate, PatchProfile, PatchRoutine, PullComment, PullMerge, PullReview, PutLocale,
    PutRemote, ReceiveMate, RemoteView, RenderIn, RestoreArtifact, SendMessage, SetArtifactState,
};
use ttyl_api::api::{AppAction, CrewMapText, StreamEvent};
use ttyl_api::api::{ChangePrototype, CopyPrototype, NewPrototypes, PatchPrototype, PinPrototype};

use crate::core::{Core, CoreError};

mod tree;

pub fn router(core: Arc<Core>) -> Router {
    Router::new()
        .route("/v1/health", get(|| async { "ok" }))
        .route("/v1/version", get(version))
        .route("/v1/stats", get(stats))
        .route("/v1/host", get(host).patch(patch_host))
        .route("/v1/hosts", get(hosts).post(add_host))
        .route("/v1/hosts/audit", get(hosts_audit))
        .route(
            "/v1/hosts/{id}",
            axum::routing::patch(patch_peer).delete(remove_peer),
        )
        .route("/v1/mates", get(list).post(create))
        .route("/v1/mates/receive", post(receive_mate))
        .route("/v1/mates/{id}", get(get_one).patch(patch))
        .route("/v1/mates/{id}/move", post(move_mate))
        .route("/v1/mates/{id}/export", post(export_mate))
        .route("/v1/mates/{id}/archive", post(archive))
        .route("/v1/mates/{id}/restart", post(restart))
        .route("/v1/mates/{id}/wake", post(wake))
        .route("/v1/mates/{id}/stop", post(stop))
        .route("/v1/mates/{id}/queue/{msg}", delete(unqueue))
        .route("/v1/mates/{id}/queue/{msg}/now", post(send_now))
        .route("/v1/mates/{id}/queue/{msg}/steer", post(steer))
        .route("/v1/mates/{id}/subagents", get(subagents))
        .route("/v1/mates/{id}/turns", get(turns))
        .route("/v1/mates/{id}/turns/{turn}/changes", get(turn_changes))
        .route(
            "/v1/mates/{id}/turns/{turn}/changes/revert",
            post(revert_change),
        )
        .route("/v1/mates/{id}/subagents/{task}/stop", post(stop_subagent))
        .route("/v1/mates/{id}/subagents/{task}/note", post(note_subagent))
        .route("/v1/mates/{id}/helpers", post(start_helper))
        .route("/v1/budget", get(budget).put(put_budget))
        .route("/v1/mates/{id}/budget/resume", post(resume_mate_budget))
        .route(
            "/v1/workspaces/{n}/budget/resume",
            post(resume_workspace_budget),
        )
        .route("/v1/mates/{id}/reopen", post(reopen))
        .route("/v1/mates/{id}/set", get(mate_set))
        .route("/v1/mates/{id}/branch", post(start_branch))
        .route("/v1/mates/{id}/sessions", get(mate_sessions))
        .route("/v1/mates/{id}/memory", get(mate_memory))
        .route("/v1/mates/{id}/tree", get(tree::mate_tree))
        .route("/v1/mates/{id}/tree/read", get(tree::mate_read))
        .route("/v1/mates/{id}/studio", get(tree::mate_studio))
        .route("/v1/mates/{id}/clear", post(clear_mate))
        .route("/v1/mates/{id}/sessions/{sid}/resume", post(resume_session))
        .route("/v1/archived", get(archived))
        .route("/v1/workspaces", get(workspaces).post(create_workspace))
        .route("/v1/workspaces/detect", post(detect_source))
        .route("/v1/workspaces/order", put(order_workspaces))
        .route("/v1/workspaces/place", post(place_workspace))
        .route("/v1/workspaces/{n}/sessions", get(workspace_sessions))
        .route("/v1/workspaces/{n}/routes", get(route_log))
        .route("/v1/workspaces/{n}/roster", post(invite))
        .route("/v1/workspaces/{n}/roster/{mate}", delete(uninvite))
        .route("/v1/workspaces/{n}/memory", get(project_memory))
        .route("/v1/workspaces/{n}/tree", get(tree::workspace_tree))
        .route("/v1/workspaces/{n}/tree/read", get(tree::workspace_read))
        .route("/v1/workspaces/{n}/studio", get(tree::workspace_studio))
        .route("/v1/workspaces/{n}/crew/lanes", get(crew_lanes))
        .route(
            "/v1/workspaces/{n}/crew/map",
            get(crew_map_file).put(save_crew_map).delete(reset_crew_map),
        )
        .route("/v1/workspaces/{n}/crew/map/check", post(check_crew_map))
        .route(
            "/v1/workspaces/{n}/crew/map/settings",
            get(crew_map_settings).put(put_crew_map_settings),
        )
        .route("/v1/workspaces/{n}/crew/map/scan", post(scan_crew_map))
        .route("/v1/workspaces/{n}/crew/map/apply", post(apply_crew_map))
        .route("/v1/workspaces/{n}/crew/map/rescan", post(rescan_crew_map))
        .route("/v1/workspaces/{n}/crew/map/drift", post(crew_drift))
        .route("/v1/workspaces/{n}/crew/map/undo", post(undo_crew_map))
        .route(
            "/v1/workspaces/{n}/crew/bounds",
            get(crew_bounds).put(put_crew_bounds),
        )
        .route(
            "/v1/workspaces/{n}/crew/bounds/undo",
            post(undo_crew_bounds),
        )
        .route("/v1/caps/memory", get(mem_caps).put(put_mem_cap))
        .route(
            "/v1/workspaces/{n}/router/map/{id}",
            post(answer_map_proposal),
        )
        .route("/v1/workspaces/{n}/router/asks/{id}", post(answer_ask))
        .route(
            "/v1/workspaces/{n}/router/bounds/{id}",
            post(answer_bounds_card),
        )
        .route(
            "/v1/workspaces/{n}/router/steer/{id}/undo",
            post(undo_steer),
        )
        .route(
            "/v1/workspaces/{n}/router/consults/{id}/cancel",
            post(cancel_consult),
        )
        .route(
            "/v1/workspaces/{n}/router/fanouts/{id}",
            post(decide_fanout),
        )
        .route(
            "/v1/workspaces/{n}/router/proposals/{id}",
            post(answer_proposal),
        )
        .route(
            "/v1/workspaces/{n}/router/chat",
            get(router_chat).post(router_say),
        )
        .route(
            "/v1/workspaces/{n}/router/coding/{turn}/cancel",
            post(cancel_captain_code),
        )
        .route(
            "/v1/workspaces/{n}/router/coding/{turn}/changes",
            get(captain_changes),
        )
        .route(
            "/v1/workspaces/{n}/call",
            get(get_call).post(start_call).delete(end_call),
        )
        .route(
            "/v1/workspaces/{n}/call/marks/{id}",
            put(put_call_mark).delete(delete_call_mark),
        )
        .route("/v1/workspaces/{n}/call/lines/{id}", put(put_call_line))
        .route(
            "/v1/workspaces/{n}/call/feeds/{feed}",
            put(put_call_feed).delete(delete_call_feed),
        )
        .route("/v1/workspaces/{n}/call/frames", post(call_frames))
        .route("/v1/workspaces/{n}/memory-pass", post(consolidate_now))
        .route("/v1/workspaces/{n}/mate-tasks", put(put_mate_tasks))
        .route("/v1/memory-passes/{id}", post(answer_memory_pass))
        .route("/v1/sessions/settled", get(settled_sessions))
        .route("/v1/import/candidates", get(import_candidates))
        .route("/v1/import", post(import))
        .route(
            "/v1/workspaces/{n}/team",
            get(team)
                .post(setup_team)
                .patch(patch_team)
                .delete(remove_team),
        )
        .route(
            "/v1/workspaces/{n}",
            get(workspace)
                .put(put_workspace)
                .patch(patch_workspace)
                .delete(remove_workspace),
        )
        .route("/v1/agents", get(agents))
        .route("/v1/agents/{id}/connection", post(agent_connection))
        .route("/v1/router", get(get_router).patch(patch_router))
        .route("/v1/routes/{id}/undo", post(undo_route))
        .route("/v1/routes/{id}/reassign", post(reassign_route))
        .route("/v1/routes/proposed", get(proposals))
        .route("/v1/routes/asking", get(asking))
        .route("/v1/routes/{id}/accept", post(accept_route))
        .route("/v1/plugins", get(plugins).post(add_plugin))
        .route(
            "/v1/plugins/{name}",
            delete(remove_plugin).patch(set_plugin_enabled),
        )
        .route("/v1/skills", get(skills).post(add_skills))
        .route("/v1/skills/catalog", get(skill_catalog))
        .route("/v1/skills/preview", post(preview_skills))
        .route("/v1/skills/{name}", delete(remove_skill))
        .route(
            "/v1/skills/{name}/profiles",
            axum::routing::put(set_skill_profiles),
        )
        .route("/v1/mates/{id}/attach", get(attach))
        .route("/v1/mates/{id}/terms", get(list_terms).post(open_term))
        .route(
            "/v1/workspaces/{n}/terms",
            get(list_workspace_terms).post(open_workspace_term),
        )
        .route("/v1/terms/{id}", delete(close_term))
        .route("/v1/terms/{id}/input", post(term_input))
        .route("/v1/terms/{id}/resize", post(resize_term))
        .route("/v1/terms/{id}/io", get(term_io))
        .route("/v1/workspaces/{n}/browser", get(browser_view))
        .route("/v1/workspaces/{n}/browser/tabs", get(browser_tabs))
        .route("/v1/mates/{id}/steps/{step}/output", get(step_output))
        .route("/v1/mates/{id}/messages", get(messages))
        .route("/v1/messages", post(send))
        .route("/v1/approvals", get(approvals))
        .route("/v1/approvals/{id}", post(answer))
        .route("/v1/profiles", get(profiles).post(create_profile))
        .route(
            "/v1/profiles/{name}",
            axum::routing::patch(patch_profile).delete(delete_profile),
        )
        .route(
            "/v1/profiles/{name}/key",
            axum::routing::put(put_profile_key).delete(delete_profile_key),
        )
        .route("/v1/routines", get(routines).post(create_routine))
        .route(
            "/v1/routines/{id}",
            axum::routing::patch(patch_routine).delete(delete_routine),
        )
        .route("/v1/routines/{id}/run", post(run_routine))
        .route("/v1/integrations", get(integrations))
        .route(
            "/v1/integrations/{id}",
            axum::routing::delete(disconnect_integration).patch(set_integration_enabled),
        )
        .route("/v1/integrations/{id}/connect", post(connect_integration))
        .route(
            "/v1/integrations/{id}/profiles",
            axum::routing::put(set_integration_profiles),
        )
        .route(
            "/v1/integrations/{id}/app",
            axum::routing::put(set_integration_app),
        )
        .route("/v1/integrations/{id}/headers", get(integration_headers))
        .route("/v1/integrations/{id}/launch", get(integration_launch))
        .route("/v1/custom-apps", post(add_custom_app))
        .route(
            "/v1/custom-apps/{id}",
            axum::routing::delete(remove_custom_app),
        )
        .route("/v1/usage", get(usage))
        .route("/v1/github", get(github).delete(github_logout))
        .route("/v1/github/login", post(github_login))
        .route("/v1/github/repos", get(github_repos))
        .route("/v1/github/clone", post(github_clone))
        .route("/v1/github/pulls/{owner}/{repo}/{number}", get(github_pull))
        .route(
            "/v1/github/pulls/{owner}/{repo}/{number}/comment",
            post(github_pull_comment),
        )
        .route(
            "/v1/github/pulls/{owner}/{repo}/{number}/review",
            post(github_pull_review),
        )
        .route(
            "/v1/github/pulls/{owner}/{repo}/{number}/merge",
            post(github_pull_merge),
        )
        .route(
            "/v1/github/issues/{owner}/{repo}/{number}",
            get(github_issue),
        )
        .route(
            "/v1/github/issues/{owner}/{repo}/{number}/comment",
            post(github_issue_comment),
        )
        .route(
            "/v1/github/issues/{owner}/{repo}/{number}/state",
            post(github_issue_state),
        )
        .route("/v1/runs", get(runs))
        .route("/v1/crew/baseline", get(crew_baseline))
        .route("/v1/crew/events", get(crew_events))
        .route("/v1/crew/touches", get(crew_touches))
        .route("/v1/crew/runs/{run}/progress", get(crew_run_progress))
        .route("/v1/crew/debug", get(crew_debug))
        .route("/v1/crew/stages/{stage}/hold", post(crew_stage_hold))
        .route("/v1/crew/scores", get(crew_scores).post(put_crew_score))
        .route("/v1/crew/rubrics", get(crew_rubrics))
        .route("/v1/crew/runs/{run}/score", get(crew_run_score))
        .route("/v1/crew/feed", get(crew_feed))
        .route("/v1/talks", get(talks))
        .route("/v1/crew/tasks/{id}/decide", post(crew_decide))
        .route("/v1/runs/{id}/reassign", post(reassign_run))
        .route("/v1/runs/{id}/nudge", post(nudge_run))
        .route("/v1/runs/{id}/release", post(release_run))
        .route("/v1/runs/{id}/hold", post(hold_run))
        .route("/v1/sessions/{id}/reassign", post(reassign_session))
        .route("/v1/sessions/{id}/pickup", post(pick_up))
        .route("/v1/factory/activity", get(activity))
        .route("/v1/merges", get(merges))
        .route("/v1/cleanup", get(cleanup).post(sweep))
        .route("/v1/merges/{id}", post(answer_merge))
        .route("/v1/files/{id}", get(file))
        .route("/v1/files/{id}/preview", get(file_preview))
        .route("/v1/artifacts", get(artifacts))
        .route("/v1/artifacts/{id}", get(artifact).delete(delete_artifact))
        .route("/v1/artifacts/{id}/v/{n}/raw", get(artifact_raw))
        .route("/v1/artifacts/{id}/restore", post(restore_artifact))
        .route("/v1/artifacts/{id}/changes", get(artifact_changes))
        .route(
            "/v1/artifacts/{id}/grants/{grant}",
            put(grant_artifact).delete(revoke_artifact),
        )
        .route(
            "/v1/artifacts/{id}/state",
            get(artifact_state).put(set_artifact_state),
        )
        .route("/v1/artifacts/{id}/message", post(page_message))
        .route("/v1/artifacts/{id}/edit", post(edit_artifact))
        .route(
            "/v1/artifacts/{id}/comments",
            get(artifact_comments).post(add_artifact_comment),
        )
        .route("/v1/prototypes", get(prototypes).post(new_prototypes))
        .route("/v1/prototypes/pin", post(pin_prototype))
        .route(
            "/v1/prototypes/{id}",
            axum::routing::patch(patch_prototype).delete(delete_prototype),
        )
        .route("/v1/prototypes/{id}/change", post(change_prototype))
        .route("/v1/prototypes/{id}/stop", post(stop_prototype))
        .route("/v1/prototypes/{id}/restore", post(restore_prototype))
        .route("/v1/prototypes/{id}/copy", post(copy_prototype))
        .route("/v1/messages/{id}/attachments/{n}", get(message_attachment))
        .route("/v1/messages/{id}/rating", put(rate_message))
        .route(
            "/v1/uploads",
            // Base64 of the largest upload, with room to spare.
            post(upload).layer(axum::extract::DefaultBodyLimit::max(
                crate::core::MAX_UPLOAD_BYTES * 4 / 3 + 64 * 1024,
            )),
        )
        .route("/v1/previews", post(preview))
        .route("/v1/render", post(render))
        .route("/v1/stream", get(stream))
        .route("/v1/locale", get(locale).put(put_locale))
        .route("/v1/appearance", get(appearance).put(put_appearance))
        .route("/v1/defaults", get(defaults).put(put_defaults))
        .route("/v1/app/action", post(app_action))
        .route("/v1/remote", get(remote).put(put_remote))
        .route("/v1/remote/pair", post(remote_pair).delete(remote_unpair))
        .route("/v1/remote/devices/{id}", delete(remote_device))
        // A peer's mates, terms and approvals go to the peer (docs/HOSTS.md).
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&core),
            crate::federation::proxy,
        ))
        .with_state(core)
}

impl IntoResponse for CoreError {
    fn into_response(self) -> Response {
        let status = match &self {
            CoreError::NotFound(_) => StatusCode::NOT_FOUND,
            CoreError::BadRequest(_) => StatusCode::BAD_REQUEST,
            CoreError::Forbidden(_) => StatusCode::FORBIDDEN,
            CoreError::Conflict(_) | CoreError::ModelAccess(_) => StatusCode::CONFLICT,
            CoreError::Internal(e) => {
                tracing::error!("internal error: {e:#}");
                StatusCode::INTERNAL_SERVER_ERROR
            }
        };
        let error = match &self {
            CoreError::Internal(_) => "internal error; see ttyld's log".to_string(),
            other => other.to_string(),
        };
        (status, Json(ErrorBody { error })).into_response()
    }
}

type ApiResult<T> = Result<T, CoreError>;

async fn list(State(core): State<Arc<Core>>) -> impl IntoResponse {
    Json(core.list_all())
}

async fn create(
    State(core): State<Arc<Core>>,
    body: Option<Json<CreateMate>>,
) -> ApiResult<impl IntoResponse> {
    let mut req = body.map(|b| b.0).unwrap_or_default();
    if req.host.as_deref() == Some(ttyl_api::api::LOCAL_HOST) {
        req.host = None;
    }
    if req.host.is_some() {
        let hosts = core
            .hosts()
            .ok_or_else(|| CoreError::NotFound("no hosts are set up here".into()))?;
        let host = req.host.clone().unwrap_or_default();
        let mate = hosts.create(&core, req).await?;
        let name = mate
            .name
            .clone()
            .unwrap_or_else(|| format!("#{}", mate.number));
        core.host_audit("host_mate_start", &host, Some(&mate.id), &name);
        return Ok((StatusCode::CREATED, Json(mate)));
    }
    Ok((StatusCode::CREATED, Json(core.create(req)?)))
}

async fn get_one(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.get(&id)?))
}

async fn patch(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<PatchMate>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.patch(&id, req)?))
}

#[derive(Debug, Default, Deserialize)]
struct ArchiveQuery {
    #[serde(default)]
    quiet: Option<bool>,
}

async fn archive(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ArchiveQuery>,
) -> ApiResult<impl IntoResponse> {
    if q.quiet == Some(true) {
        core.close_moved(&id)?;
    } else {
        core.archive(&id)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn move_mate(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<MoveMate>,
) -> ApiResult<impl IntoResponse> {
    let hosts = core
        .hosts()
        .ok_or_else(|| CoreError::NotFound("no hosts are set up here".into()))?;
    let mate = hosts.move_mate(&core, &id, req).await?;
    Ok((StatusCode::CREATED, Json(mate)))
}

async fn export_mate(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    body: Option<Json<ExportMate>>,
) -> ApiResult<impl IntoResponse> {
    let req = body.map(|b| b.0).unwrap_or_default();
    Ok(Json(core.export_mate(&id, req).await?))
}

async fn receive_mate(
    State(core): State<Arc<Core>>,
    Json(req): Json<ReceiveMate>,
) -> ApiResult<impl IntoResponse> {
    Ok((StatusCode::CREATED, Json(core.receive_mate(req).await?)))
}

async fn restart(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.restart(&id)?))
}

async fn wake(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.wake_mate(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn stop(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.stop(&id)?))
}

async fn unqueue(
    State(core): State<Arc<Core>>,
    Path((id, msg)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.unqueue(&id, &msg)?))
}

async fn send_now(
    State(core): State<Arc<Core>>,
    Path((id, msg)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.send_now(&id, &msg)?))
}

async fn steer(
    State(core): State<Arc<Core>>,
    Path((id, msg)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.steer(&id, &msg)?))
}

async fn subagents(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.subagents(&id)?))
}

async fn turns(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.turns(&id)?))
}

async fn turn_changes(
    State(core): State<Arc<Core>>,
    Path((id, turn)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    // Git runs here, off the async threads.
    let changes = tokio::task::spawn_blocking(move || core.turn_changes(&id, &turn))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(changes))
}

#[derive(serde::Deserialize)]
struct RevertChange {
    root: String,
    path: String,
}

async fn revert_change(
    State(core): State<Arc<Core>>,
    Path((id, turn)): Path<(String, String)>,
    Json(body): Json<RevertChange>,
) -> ApiResult<impl IntoResponse> {
    tokio::task::spawn_blocking(move || core.revert_change(&id, &turn, &body.root, &body.path))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(StatusCode::NO_CONTENT)
}

async fn stop_subagent(
    State(core): State<Arc<Core>>,
    Path((id, task)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    core.stop_subagent(&id, &task)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn note_subagent(
    State(core): State<Arc<Core>>,
    Path((id, task)): Path<(String, String)>,
    Json(req): Json<ttyl_api::api::SubagentNote>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.note_subagent(&id, &task, &req.text)?))
}

async fn start_helper(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::StartHelper>,
) -> ApiResult<impl IntoResponse> {
    Ok((StatusCode::CREATED, Json(core.start_helper(&id, req)?)))
}

async fn upload(
    State(core): State<Arc<Core>>,
    device: Option<axum::Extension<crate::remote::DeviceAuth>>,
    Json(req): Json<ttyl_api::api::Upload>,
) -> ApiResult<impl IntoResponse> {
    let scope = device.map(|d| d.0.id).unwrap_or_default();
    Ok(Json(core.upload_idempotent(&scope, &req)?))
}

async fn preview(
    State(core): State<Arc<Core>>,
    device: Option<axum::Extension<crate::remote::DeviceAuth>>,
    Json(req): Json<ttyl_api::api::PreviewIn>,
) -> ApiResult<impl IntoResponse> {
    let phone = device.is_some_and(|d| d.0.kind == ttyl_api::api::DeviceKind::Phone);
    Ok(Json(if phone {
        core.preview_upload(&req.path)?
    } else {
        core.preview(&req.path)?
    }))
}

/// A hub's workspace, on this machine (docs/HOSTS.md, core/placed.rs).
async fn place_workspace(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::PlaceWorkspace>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.place_workspace(req).await?))
}

async fn reopen(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.reopen(&id)?))
}

/// A mate's folder and worktrees (core/set.rs).
async fn mate_set(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    // Runs git in each worktree: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.mate_set(&id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// One branch across a mate's worktrees (`/branch` in the bar).
async fn start_branch(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::StartBranch>,
) -> ApiResult<impl IntoResponse> {
    // Fetches every repository: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.start_branch(&id, &req.name))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn workspaces(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.workspaces()))
}

/// What a folder or file picked in the workspace form holds.
async fn detect_source(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::DetectSource>,
) -> ApiResult<impl IntoResponse> {
    // Reads folders and may run git: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.detect_source(&req.path))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn workspace(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.workspace(n)?))
}

/// Makes a workspace on a number ttyld picks, never one used before.
async fn create_workspace(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::PutWorkspace>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.create_workspace(req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok((StatusCode::CREATED, Json(out)))
}

/// Puts the tabs in the owner's order; answers every workspace, in it.
async fn order_workspaces(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::WorkspaceOrder>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.order_workspaces(&req.order)?))
}

async fn patch_workspace(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PatchWorkspace>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.patch_workspace(n, req)?))
}

async fn put_mate_tasks(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PutMateTasks>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.set_mate_tasks(n, req.mate_tasks)?))
}

async fn put_workspace(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PutWorkspace>,
) -> ApiResult<impl IntoResponse> {
    // A restart can run git for worktrees: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.put_workspace(n, req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// The coding agents a mate can run on, which this Mac has, and their
/// models. Asks stale agents again in the background.
async fn agents(State(core): State<Arc<Core>>) -> impl IntoResponse {
    let catalog = Arc::clone(core.agents());
    catalog.refresh();
    // Finding the agents touches the disk: off the async threads.
    let list = tokio::task::spawn_blocking(move || catalog.list()).await;
    Json(list.unwrap_or_default())
}

/// A local login flow observed a change. Clients never send an identity or credentials.
async fn agent_connection(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(change): Json<ttyl_api::api::AgentConnectionChange>,
) -> ApiResult<StatusCode> {
    if crate::agents::by_id(&id).is_none() {
        return Err(CoreError::NotFound("unknown coding agent".into()));
    }
    core.agents().connection_changed(&id, change.disconnected);
    Ok(StatusCode::NO_CONTENT)
}

/// The router's agent and model, and what Auto picks now
/// (core/router.rs). Finding the agents touches the disk.
async fn get_router(State(core): State<Arc<Core>>) -> impl IntoResponse {
    let view = tokio::task::spawn_blocking(move || core.router()).await;
    match view {
        Ok(v) => Json(v).into_response(),
        Err(e) => CoreError::Internal(e.into()).into_response(),
    }
}

async fn patch_router(
    State(core): State<Arc<Core>>,
    Json(req): Json<PatchRouter>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.set_router(req))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

/// Takes a route's message back (docs/PROJECTS-PHASE-4.md, 4.5).
async fn undo_route(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.undo_route(&id)?))
}

/// Sends a route's message to another mate instead.
async fn reassign_route(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ReassignRoute>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.reassign_route(&id, &req.mate_id)?))
}

/// The open proposals of a new mate (docs/PROJECTS-PHASE-4.md, 4.6).
async fn proposals(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.proposals()?))
}

/// Routes the router couldn't decide, waiting for the owner to pick a mate.
async fn asking(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.asking()?))
}

/// The owner's answer to a proposed mate: start it, or give the message to
/// a mate there is.
async fn accept_route(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::AcceptRoute>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.accept_route(&id, req.mate_id.as_deref())?))
}

async fn plugins(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.plugins()))
}

async fn add_plugin(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::AddPlugin>,
) -> ApiResult<impl IntoResponse> {
    // git clone and unzip: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.add_plugin(req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok((StatusCode::CREATED, Json(out)))
}

async fn remove_plugin(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.remove_plugin(&name)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn set_plugin_enabled(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
    Json(req): Json<ttyl_api::api::SetEnabled>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.set_plugin_enabled(&name, req.enabled)?))
}

async fn skills(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.skills()))
}

async fn skill_catalog(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.skill_catalog()))
}

async fn preview_skills(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::PreviewSkills>,
) -> ApiResult<impl IntoResponse> {
    // git clone and unzip: off the async threads.
    let out = tokio::task::spawn_blocking(move || core.preview_skills(&req.source))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn add_skills(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::AddSkills>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.add_skills(req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok((StatusCode::CREATED, Json(out)))
}

async fn set_skill_profiles(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
    Json(req): Json<ttyl_api::api::SkillProfiles>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.set_skill_profiles(&name, req.profiles)?))
}

async fn remove_skill(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.remove_skill(&name)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn remove_workspace(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let moved = tokio::task::spawn_blocking(move || core.remove_workspace(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(serde_json::json!({ "moved": moved })))
}

async fn archived(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.archived()?))
}

async fn attach(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        serde_json::json!({ "command": core.attach_command(&id)? }),
    ))
}

#[derive(Deserialize)]
struct Page {
    before: Option<i64>,
    limit: Option<u32>,
}

async fn messages(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(page): Query<Page>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.messages(
        &id,
        page.before,
        page.limit.unwrap_or(100),
    )?))
}

async fn mate_sessions(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.mate_sessions(&id)?))
}

/// Saves the mate's session and starts it on a new one, in its own
/// workspace or the one the body names. Clients send no body at all, or an
/// empty one with a JSON content type.
async fn clear_mate(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    body: axum::body::Bytes,
) -> ApiResult<impl IntoResponse> {
    let req: ClearMate = if body.trim_ascii().is_empty() {
        ClearMate::default()
    } else {
        serde_json::from_slice(&body).map_err(|e| CoreError::BadRequest(e.to_string()))?
    };
    Ok(Json(core.clear(&id, req.workspace)?))
}

/// Invites a global mate into a workspace's roster.
async fn invite(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<InviteMate>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.invite(n, &req.mate_id)?))
}

async fn uninvite(
    State(core): State<Arc<Core>>,
    Path((n, mate)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.uninvite(n, &mate)?))
}

/// A mate's own memory folder, for the app to open.
async fn mate_memory(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.mate_memory(&id)?))
}

/// A workspace's project memory folder, for the app to open.
async fn project_memory(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.project_memory(n)?))
}

/// Workspace `n`'s crew map file, for the editor (#581).
async fn crew_map_file(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_map_file(n)?))
}

/// Workspace `n`'s router chat (#574).
async fn router_chat(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.router_chat(n)?))
}

/// The owner's answer to a mate's relayed ask (#717).
async fn answer_ask(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(req): Json<ttyl_api::api::RouterAskAnswer>,
) -> ApiResult<impl IntoResponse> {
    let done = tokio::task::spawn_blocking(move || core.answer_ask(n, &id, &req.text))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(done))
}

/// The owner stops the router asking a mate (K2).
async fn cancel_consult(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    let done = tokio::task::spawn_blocking(move || core.cancel_router_consult(n, &id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(done))
}

/// The owner's decision on a blocked-fanout card (#577, #719).
async fn decide_fanout(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(req): Json<ttyl_api::api::RouterFanoutDecision>,
) -> ApiResult<impl IntoResponse> {
    let done = tokio::task::spawn_blocking(move || core.decide_fanout(n, &id, req.decision))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(done))
}

/// The owner's answer to a "no free mate" card (#660).
async fn answer_proposal(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(answer): Json<ttyl_api::api::ProposalAnswer>,
) -> ApiResult<impl IntoResponse> {
    let done = tokio::task::spawn_blocking(move || core.answer_proposal(n, &id, answer))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(done))
}

/// The owner says something to the workspace's router; it answers in the
/// same call.
async fn router_say(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::RouterChatSay>,
) -> ApiResult<impl IntoResponse> {
    // Its own task: a client that drops the connection while the Captain
    // thinks (the phone in the background) must not cancel its answer, which
    // the owner's stored line would then wait on forever.
    let task = tokio::spawn(async move {
        core.router_say_turn(
            n,
            &req.text,
            &req.attachments,
            &req.artifacts,
            req.client_turn.as_deref(),
        )
        .await
    });
    let chat = task
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(chat))
}

async fn cancel_captain_code(
    State(core): State<Arc<Core>>,
    Path((n, turn)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.cancel_captain_turn(n, &turn)?))
}

async fn captain_changes(
    State(core): State<Arc<Core>>,
    Path((n, turn)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    let changes = tokio::task::spawn_blocking(move || core.captain_changes(n, &turn))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(changes))
}

/// What a draft of the map parses to, without saving it.
async fn check_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<CrewMapText>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.check_crew_map(n, &req.text)?))
}

/// Saves the map when it is valid (400 with the error otherwise).
async fn save_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<CrewMapText>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.save_crew_map_from(
        n,
        &req.text,
        req.base_card.as_deref(),
    )?))
}

/// Workspace `n`'s map mode and pinned lines (#783).
async fn crew_map_settings(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_map_settings(n)?))
}

async fn put_crew_map_settings(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PutCrewMapSettings>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.put_crew_map_settings(n, req)?))
}

/// A scan's draft with the pinned lines kept. Reads only.
async fn scan_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.draft_crew_map(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Saves a map (the given text, or a fresh scan's) without pinning it.
async fn apply_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::ApplyCrewMap>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.apply_crew_map(n, req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Rescans and handles the draft by the workspace's map mode.
async fn rescan_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.rescan_crew_map(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Runs the weekly drift check now, without waiting for the week.
async fn crew_drift(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.crew_drift(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn undo_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.undo_crew_map(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// The crew's bounds (docs/CREW-STEERING.md).
async fn crew_bounds(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.crew_bounds(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn put_crew_bounds(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PutCrewBounds>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.put_crew_bounds(n, req))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

async fn undo_crew_bounds(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.undo_crew_bounds(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// The owner's answer to a bounds card the Captain proposed.
async fn answer_bounds_card(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(req): Json<ttyl_api::api::BoundsDecision>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.answer_bounds_card(n, &id, req.answer))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// The owner takes back one change the Captain made to a mate.
async fn undo_steer(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.undo_steer(n, &id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// The owner's answer to a map proposal card (#783).
async fn answer_map_proposal(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(req): Json<ttyl_api::api::MapProposalDecision>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.answer_map_proposal(n, &id, req.answer))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Drops the map file: the default map applies again.
async fn reset_crew_map(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.reset_crew_map(n)?))
}

/// Workspace `n`'s call (core/call.rs).
async fn get_call(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.get_call(n)?))
}

async fn start_call(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.start_call(n)?))
}

async fn end_call(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.end_call(n)?))
}

async fn put_call_mark(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(shape): Json<ttyl_api::api::CallShape>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.put_call_mark(n, &id, shape)?))
}

async fn delete_call_mark(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.delete_call_mark(n, &id)?))
}

async fn put_call_line(
    State(core): State<Arc<Core>>,
    Path((n, id)): Path<(u32, String)>,
    Json(line): Json<ttyl_api::api::CallLineIn>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.put_call_line(n, &id, line)?))
}

async fn put_call_feed(
    State(core): State<Arc<Core>>,
    Path((n, feed)): Path<(u32, ttyl_api::api::CallFeed)>,
    Json(frame): Json<ttyl_api::api::CallFrameIn>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.put_call_feed(n, feed, frame)?))
}

async fn delete_call_feed(
    State(core): State<Arc<Core>>,
    Path((n, feed)): Path<(u32, ttyl_api::api::CallFeed)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.delete_call_feed(n, feed)?))
}

async fn call_frames(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.call_frames(n)?))
}

/// Runs a consolidation pass of a workspace's memory now
/// (docs/PROJECTS-PHASE-3.md, 3.6).
async fn consolidate_now(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.consolidate_now(n))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

/// The owner's answer to a proposed pass. Accepting commits the memory
/// folder around it, so it runs off the async threads.
async fn answer_memory_pass(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<AnswerMemoryPass>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.answer_memory_pass(&id, req.action))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

/// The switch may ask an ACP agent whether it still lists an imported
/// session (core/backlog.rs), so it runs off the async threads.
async fn resume_session(
    State(core): State<Arc<Core>>,
    Path((id, sid)): Path<(String, String)>,
) -> ApiResult<impl IntoResponse> {
    let session = tokio::task::spawn_blocking(move || core.switch_session(&id, Some(&sid)))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(session))
}

/// A page of a project's sessions, in one state with `?state=`: `backlog`
/// lists what a mate can pick up.
#[derive(Deserialize)]
struct SessionsPage {
    before: Option<i64>,
    limit: Option<u32>,
    state: Option<ttyl_api::api::SessionState>,
}

async fn workspace_sessions(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Query(page): Query<SessionsPage>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.workspace_sessions_in(
        n,
        page.state,
        page.before,
        page.limit.unwrap_or(100),
    )?))
}

#[derive(Deserialize)]
struct RoutesPage {
    before: Option<i64>,
    limit: Option<u32>,
}

/// A project's routing history: each owner message and who got it.
async fn route_log(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Query(page): Query<RoutesPage>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.route_log(
        n,
        page.before,
        page.limit.unwrap_or(100),
    )?))
}

async fn settled_sessions(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.settled_sessions()?))
}

#[derive(Deserialize)]
struct CandidatesQuery {
    #[serde(default)]
    stream: bool,
}

/// The projects other agents' sessions ran in.
/// `?stream=true` answers with the files' candidates at once
/// and sends each ACP agent's list as a `scan` event (5.5).
async fn import_candidates(
    State(core): State<Arc<Core>>,
    Query(q): Query<CandidatesQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.import_candidates(q.stream).await?))
}

/// Brings candidates in as projects with their recent sessions in the
/// backlog. It runs in the background;
/// progress comes as `import` events on the stream.
async fn import(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::ImportRequest>,
) -> ApiResult<impl IntoResponse> {
    core.import(req)?;
    Ok(StatusCode::ACCEPTED)
}

async fn send(
    State(core): State<Arc<Core>>,
    device: Option<axum::Extension<crate::remote::DeviceAuth>>,
    Json(req): Json<SendMessage>,
) -> ApiResult<impl IntoResponse> {
    let scope = device.map(|d| d.0.id).unwrap_or_default();
    if let Some(hosts) = core.hosts().filter(|h| h.names_peers(&req)) {
        let res = hosts.send(req, |r| core.send_idempotent(&scope, r)).await?;
        return Ok(Json(res));
    }
    Ok(Json(core.send_idempotent(&scope, req)?))
}

async fn approvals(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.approvals_all()?))
}

async fn answer(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<AnswerApproval>,
) -> ApiResult<impl IntoResponse> {
    core.answer(&id, req.behavior)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn profiles(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.profile_views()?))
}

async fn create_profile(
    State(core): State<Arc<Core>>,
    Json(req): Json<CreateProfile>,
) -> ApiResult<impl IntoResponse> {
    Ok((StatusCode::CREATED, Json(core.create_profile(req)?)))
}

async fn patch_profile(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
    Json(req): Json<PatchProfile>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.patch_profile(&name, req)?))
}

async fn put_profile_key(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
    Json(req): Json<ttyl_api::api::PutProfileKey>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.set_profile_key(&name, req)?))
}

async fn delete_profile_key(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.delete_profile_key(&name)?))
}

async fn delete_profile(
    State(core): State<Arc<Core>>,
    Path(name): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.delete_profile(&name)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Debug, Deserialize)]
struct RoutinesQuery {
    workspace: Option<u32>,
}

async fn routines(
    State(core): State<Arc<Core>>,
    Query(q): Query<RoutinesQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.routines_in(q.workspace)?))
}

async fn create_routine(
    State(core): State<Arc<Core>>,
    req: Result<Json<CreateRoutine>, axum::extract::rejection::JsonRejection>,
) -> ApiResult<impl IntoResponse> {
    let Json(req) = req.map_err(|e| CoreError::BadRequest(e.body_text()))?;
    Ok((StatusCode::CREATED, Json(core.create_routine(req)?)))
}

async fn patch_routine(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<PatchRoutine>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.patch_routine(&id, req)?))
}

async fn delete_routine(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.delete_routine(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn run_routine(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let core2 = Arc::clone(&core);
    let view = tokio::task::spawn_blocking(move || core2.run_routine(&id))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

/// This binary's path and its modified time (unix seconds) when ttyld
/// started, so the app can see a rebuild that kept the API unchanged.
static BUILD: std::sync::OnceLock<(String, Option<u64>)> = std::sync::OnceLock::new();

/// Records which binary is running. Call once at startup, before a
/// rebuild can replace the file.
pub fn note_build() {
    BUILD.get_or_init(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        let built = std::fs::metadata(&exe)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        (exe.display().to_string(), built)
    });
}

/// Which build this is, so the app can spot a ttyld older than itself.
async fn version() -> impl IntoResponse {
    let (exe, built) = BUILD.get().cloned().unwrap_or_default();
    Json(serde_json::json!({
        "api": ttyl_api::API_LEVEL,
        "schema": ttyl_api::API_SCHEMA,
        "version": env!("CARGO_PKG_VERSION"),
        "pid": std::process::id(),
        "exe": exe,
        "built": built,
    }))
}

/// What each mate costs: memory footprint, open files, state and how long
/// its last wake took (issue #485). Local only: the remote allowlist
/// doesn't list it.
async fn stats(State(core): State<Arc<Core>>) -> impl IntoResponse {
    // Reads the process table, which blocks.
    let stats = tokio::task::spawn_blocking(move || core.stats()).await;
    match stats {
        Ok(s) => Json(s).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// The coding team in a workspace.
async fn team(State(core): State<Arc<Core>>, Path(n): Path<u32>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.team(n)?))
}

/// Sets the coding team up in a workspace (it starts pm, eng and review).
async fn setup_team(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.setup_team(n))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

/// Changes a workspace's team: where it takes its issues from.
async fn patch_team(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::PatchTeam>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(match req.issues {
        Some(i) => core.set_team_issues(n, &i)?,
        None => core.team(n)?,
    }))
}

async fn remove_team(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.remove_team(n)?))
}

#[derive(Deserialize)]
struct RunsQuery {
    limit: Option<u32>,
    /// Only the coding team's runs, not every handoff.
    #[serde(default)]
    team: bool,
    /// Only the runs of the team in this workspace.
    workspace: Option<u32>,
}

#[derive(Deserialize)]
struct BaselineQuery {
    workspace: Option<u32>,
    /// How far back the "before" period reaches; 30 by default.
    days: Option<u32>,
}

/// The team-flow baseline of a workspace and, once Crew is on, the same
/// numbers for the time with it on (#603).
async fn crew_baseline(
    State(core): State<Arc<Core>>,
    Query(q): Query<BaselineQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_baseline(
        q.workspace.unwrap_or(1),
        q.days.unwrap_or(30),
    )?))
}

#[derive(Deserialize)]
struct EventsQuery {
    workspace: Option<u32>,
    /// Read as this mate: from its cursor, moving it. Without `after`.
    mate: Option<String>,
    /// With `mate`: the mate's session whose cursor to read and move; the
    /// mate's default one when absent (#658).
    session: Option<String>,
    /// Read after this seq without moving any cursor.
    after: Option<i64>,
    limit: Option<u32>,
}

/// The Crew event log of a workspace after a cursor (#559).
async fn crew_events(
    State(core): State<Arc<Core>>,
    Query(q): Query<EventsQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_events_in(
        q.workspace.unwrap_or(1),
        q.mate.as_deref(),
        q.session.as_deref(),
        q.after,
        q.limit.unwrap_or(100),
    )?))
}

#[derive(Deserialize)]
struct TouchesQuery {
    workspace: Option<u32>,
    session: Option<String>,
    mate: Option<String>,
    /// `file` or `branch`.
    kind: Option<String>,
    /// A branch name, or a file path or name.
    name: Option<String>,
    limit: Option<u32>,
}

/// The files and branches sessions of a workspace touched (#564).
async fn crew_touches(
    State(core): State<Arc<Core>>,
    Query(q): Query<TouchesQuery>,
) -> ApiResult<impl IntoResponse> {
    let filter = crate::core::crew_touches::TouchFilter {
        session: q.session,
        mate: q.mate,
        kind: q.kind,
        name: q.name,
    };
    Ok(Json(core.session_touches(
        q.workspace.unwrap_or(1),
        &filter,
        q.limit.unwrap_or(100),
    )?))
}

/// How the live claims of one run are getting on (core/crew_progress.rs):
/// what each holder started, has done and waits on, all of it observed.
async fn crew_run_progress(
    State(core): State<Arc<Core>>,
    Path(run): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_run_progress(&run)))
}

#[derive(Deserialize)]
struct ScoresQuery {
    workspace: Option<u32>,
    /// Only the scores of this mate.
    mate: Option<String>,
    limit: Option<u32>,
}

/// The evals scores of a workspace, newest first.
async fn crew_scores(
    State(core): State<Arc<Core>>,
    Query(q): Query<ScoresQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_scores(
        q.workspace.unwrap_or(1),
        q.mate.as_deref(),
        q.limit.unwrap_or(100),
    )?))
}

#[derive(Deserialize)]
struct RubricsQuery {
    workspace: Option<u32>,
}

/// The scorer rubrics of a workspace (#591): the stored file, or the defaults.
async fn crew_rubrics(
    State(core): State<Arc<Core>>,
    Query(q): Query<RubricsQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_rubrics(q.workspace.unwrap_or(1))?))
}

/// The 0 to 1 grade of a finished run (#592); 404 until it is scored.
async fn crew_run_score(
    State(core): State<Arc<Core>>,
    Path(run): Path<String>,
    Query(q): Query<RubricsQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_run_score(q.workspace.unwrap_or(1), &run)?))
}

#[derive(Deserialize)]
struct FeedQuery {
    workspace: Option<u32>,
    /// The mate's id.
    mate: String,
    /// Only the events of this run.
    run: Option<String>,
    /// How many held items come along with the counts, up to 200.
    held: Option<u32>,
}

/// What the crew's events mean to one mate (#667): urgent, the digest with
/// its slots, and what was held.
async fn crew_feed(
    State(core): State<Arc<Core>>,
    Query(q): Query<FeedQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.crew_feed(
        q.workspace.unwrap_or(1),
        &q.mate,
        q.run.as_deref().filter(|r| !r.is_empty()),
        q.held.unwrap_or(0),
    )?))
}

#[derive(Deserialize)]
struct PutScoreQuery {
    workspace: Option<u32>,
}

/// Records one evals score; a repeat of (subject, scorer) replaces it.
async fn put_crew_score(
    State(core): State<Arc<Core>>,
    Query(q): Query<PutScoreQuery>,
    Json(body): Json<ttyl_api::api::CrewScore>,
) -> ApiResult<impl IntoResponse> {
    core.put_crew_score(q.workspace.unwrap_or(1), body)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

#[derive(Deserialize)]
struct TalksQuery {
    workspace: Option<u32>,
    /// Only talks this mate asked or was asked.
    mate: Option<String>,
    limit: Option<u32>,
}

/// Consults, box reads and recalls, newest first.
async fn talks(
    State(core): State<Arc<Core>>,
    Query(q): Query<TalksQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.talks(
        q.workspace.unwrap_or(1),
        q.mate.as_deref(),
        q.limit.unwrap_or(100),
    )?))
}

#[derive(Deserialize)]
struct DebugQuery {
    workspace: Option<u32>,
    /// How many events the tail shows; 20 by default.
    tail: Option<u32>,
    /// Count what the crew did since this moment (ms) into `today`.
    since: Option<i64>,
}

/// Queues, stages, claims and the event log tail of a workspace (#565).
async fn crew_debug(
    State(core): State<Arc<Core>>,
    Query(q): Query<DebugQuery>,
) -> ApiResult<impl IntoResponse> {
    let n = q.workspace.unwrap_or(1);
    let mut out = core.crew_debug(n, q.tail.unwrap_or(20))?;
    if let (true, Some(since)) = (out.crew, q.since) {
        out.today = Some(core.crew_today(n, since)?);
    }
    Ok(Json(out))
}

/// Project the debug snapshot onto the fields available to paired phones.
async fn crew_lanes(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    use serde_json::json;

    let snapshot = core.crew_debug(n, 200)?;
    let stages: Vec<_> = snapshot
        .stages
        .into_iter()
        .map(|stage| {
            let mates: Vec<_> = stage
                .mates
                .into_iter()
                .map(|mate| json!({"mate_id": mate.mate_id, "busy": mate.busy, "run": mate.run}))
                .collect();
            json!({"stage": stage.stage, "mates": mates, "queued": stage.queued})
        })
        .collect();
    let leases: Vec<_> = snapshot
        .leases
        .into_iter()
        .map(|lease| {
            let mut view = json!({
                "mate_id": lease.mate_id,
                "stage": lease.stage,
                "run": lease.run,
                "run_tag": lease.run_tag,
                "task": lease.task,
            });
            if let Some(wait) = lease.wait {
                view["wait"] = json!({"on": wait.on, "note": wait.note});
            }
            view
        })
        .collect();
    Ok(Json(json!({
        "workspace": snapshot.workspace,
        "crew": snapshot.crew,
        "stages": stages,
        "leases": leases,
        "events": snapshot.events,
    })))
}

/// Holds or releases a stage of the crew map (#948).
async fn crew_stage_hold(
    State(core): State<Arc<Core>>,
    Path(stage): Path<String>,
    Query(q): Query<DebugQuery>,
    Json(body): Json<ttyl_api::api::CrewStageHold>,
) -> ApiResult<impl IntoResponse> {
    let changed = core.crew_stage_hold(q.workspace.unwrap_or(1), &stage, body.held)?;
    Ok(Json(
        serde_json::json!({ "ok": true, "held": body.held, "changed": changed }),
    ))
}

/// The owner's decision on a task blocked by a failed need (#562).
async fn crew_decide(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<ttyl_api::api::CrewDecide>,
) -> ApiResult<impl IntoResponse> {
    let said = core.crew_decide(&id, body.decision)?;
    Ok(Json(serde_json::json!({ "ok": true, "said": said })))
}

async fn runs(
    State(core): State<Arc<Core>>,
    Query(q): Query<RunsQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.runs(
        q.limit.unwrap_or(10),
        q.team,
        q.workspace,
    )?))
}

/// Gives a session, with its messages, to another mate
/// (docs/PROJECTS-PHASE-4.md, 4.7). A mate's wrap-up can stop its turn, so
/// it runs off the async threads.
async fn reassign_session(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::ReassignSession>,
) -> ApiResult<impl IntoResponse> {
    let session = tokio::task::spawn_blocking(move || core.reassign_session(&id, &req.mate_id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(session))
}

/// A mate picks a backlog session up. The
/// mate it leaves may wrap up first, so it runs off the async threads.
async fn pick_up(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::PickUp>,
) -> ApiResult<impl IntoResponse> {
    let session = tokio::task::spawn_blocking(move || core.pick_up(&id, &req.mate_id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(session))
}

/// Gives a run's active step to another mate.
async fn reassign_run(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::ReassignSession>,
) -> ApiResult<impl IntoResponse> {
    let session = tokio::task::spawn_blocking(move || core.reassign_run(&id, &req.mate_id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(session))
}

/// The owner's Nudge on a stuck note (#659): asks the holders of the run's
/// claims where it stands.
async fn nudge_run(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let told = tokio::task::spawn_blocking(move || core.nudge_run(&id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(ttyl_api::api::RunNudged { nudged: told }))
}

/// The owner's Release on a stuck note (#659): ends the run's claims and puts
/// the work at the front of its stage queue.
async fn release_run(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let released = tokio::task::spawn_blocking(move || core.release_run(&id))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(ttyl_api::api::RunReleased {
        released: released
            .into_iter()
            .map(|(mate, stage)| ttyl_api::api::RunReleasedClaim { mate, stage })
            .collect(),
    }))
}

/// The owner's Pause (`held`) or Resume on a bounce card: a held run is
/// handed to no mate until resumed.
async fn hold_run(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::RunHold>,
) -> ApiResult<impl IntoResponse> {
    let held = req.held;
    let released = tokio::task::spawn_blocking(move || core.hold_run(&id, held))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(ttyl_api::api::RunHeld {
        held,
        released: released
            .into_iter()
            .map(|(mate, stage)| ttyl_api::api::RunReleasedClaim { mate, stage })
            .collect(),
    }))
}

#[derive(Deserialize)]
struct Days {
    days: Option<u32>,
    workspace: Option<u32>,
}

async fn activity(
    State(core): State<Arc<Core>>,
    Query(q): Query<Days>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.activity(q.days.unwrap_or(182), q.workspace)?))
}

/// What the last cleanup sweep removed and kept (core/cleanup.rs).
async fn cleanup(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.cleanup()))
}

/// Runs the cleanup sweep now.
async fn sweep(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.sweep())
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))?;
    Ok(Json(view))
}

async fn merges(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.merges()?))
}

/// The owner's answer to a merge card. Merging runs here, with the
/// requesting mate's profile's GitHub sign-in; a failure leaves the card
/// open with the reason.
async fn answer_merge(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<AnswerMerge>,
) -> ApiResult<impl IntoResponse> {
    let view = match req.action {
        MergeAction::Decline => core.decline_merge(&id, req.note)?,
        // Its own task: a client that drops the connection mid-merge (the
        // phone in the background) must not cancel the write that follows
        // GitHub's answer (#795).
        MergeAction::Merge => {
            let (scope, method) = (req.scope, req.method.unwrap_or_default());
            let task = tokio::spawn({
                let core = Arc::clone(&core);
                async move { core.merge_card(&id, scope, method).await }
            });
            task.await
                .map_err(|e| crate::core::CoreError::Internal(e.into()))??
        }
    };
    Ok(Json(view))
}

#[derive(Deserialize)]
struct ProfileQuery {
    profile: Option<String>,
}

impl ProfileQuery {
    fn name(&self) -> &str {
        self.profile.as_deref().unwrap_or("default")
    }
}

async fn integrations(
    State(core): State<Arc<Core>>,
    Query(q): Query<ProfileQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.list(q.name())?))
}

async fn connect_integration(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    body: Option<Json<ConnectIntegration>>,
) -> ApiResult<impl IntoResponse> {
    let body = body.map(|b| b.0).unwrap_or_default();
    let profile = body.profile.unwrap_or_else(|| "default".into());
    let started = core
        .integrations()?
        .connect(&id, &profile, body.profiles)
        .await?;
    Ok(Json(started))
}

async fn set_integration_profiles(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::IntegrationProfiles>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.set_profiles(&id, req.profiles)?))
}

async fn disconnect_integration(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.disconnect(&id, q.name())?))
}

async fn set_integration_enabled(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
    Json(req): Json<ttyl_api::api::SetEnabled>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.set_enabled(
        &id,
        q.name(),
        req.enabled,
    )?))
}

async fn set_integration_app(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(app): Json<IntegrationApp>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.set_app(&id, app)?))
}

async fn add_custom_app(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::AddCustomApp>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.add_custom(req).await?))
}

async fn remove_custom_app(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.integrations()?.remove_custom(&id)?;
    Ok(axum::http::StatusCode::NO_CONTENT)
}

async fn usage(State(core): State<Arc<Core>>) -> Json<ttyl_api::api::UsageView> {
    Json(core.usage())
}

async fn github(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.github()?.view()))
}

async fn github_login(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.github()?.login().await?))
}

async fn github_logout(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.github()?.logout()?))
}

async fn github_repos(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.github()?.repos().await?))
}

/// A pull request for its side panel tab, and the owner's comment, review
/// and merge from there (github/pulls.rs).
async fn github_pull(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .pull(&format!("{owner}/{repo}"), number)
            .await?,
    ))
}

async fn github_pull_comment(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
    Json(req): Json<PullComment>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .pull_comment(&format!("{owner}/{repo}"), number, &req.body)
            .await?,
    ))
}

async fn github_pull_review(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
    Json(req): Json<PullReview>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .pull_review(&format!("{owner}/{repo}"), number, &req.event, &req.body)
            .await?,
    ))
}

async fn github_pull_merge(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
    Json(req): Json<PullMerge>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .pull_merge(&format!("{owner}/{repo}"), number, req.method.as_deref())
            .await?,
    ))
}

/// An issue for its side panel tab, and the owner's comment, close and
/// reopen from there (github/pulls.rs).
async fn github_issue(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .issue(&format!("{owner}/{repo}"), number)
            .await?,
    ))
}

async fn github_issue_comment(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
    Json(req): Json<PullComment>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .issue_comment(&format!("{owner}/{repo}"), number, &req.body)
            .await?,
    ))
}

async fn github_issue_state(
    State(core): State<Arc<Core>>,
    Path((owner, repo, number)): Path<(String, String, u64)>,
    Json(req): Json<IssueState>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(
        core.github()?
            .issue_state(
                &format!("{owner}/{repo}"),
                number,
                &req.state,
                req.reason.as_deref(),
            )
            .await?,
    ))
}

async fn github_clone(
    State(core): State<Arc<Core>>,
    Json(req): Json<CloneRepo>,
) -> ApiResult<impl IntoResponse> {
    let root = core.defaults().clone_folder.map(std::path::PathBuf::from);
    Ok(Json(
        core.github()?
            .clone_repo(&req.full_name, req.into.as_deref(), root.as_deref())
            .await?,
    ))
}

/// For a session's `headersHelper` (`ttyld header`), never for the UI.
async fn integration_headers(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.headers(&id, q.name()).await?))
}

/// For `ttyld mcp`, which starts a local server the owner added; never
/// for the UI.
async fn integration_launch(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ProfileQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.integrations()?.launch(&id, q.name())?))
}

async fn file(State(core): State<Arc<Core>>, Path(id): Path<String>) -> ApiResult<Response> {
    let (name, path) = core.file(&id)?;
    download(&name, &path).await
}

/// A sent image as a data URL's parts, so the box shows it inline like an
/// attachment (components/ImageGrid.tsx).
async fn file_preview(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.file_preview(&id)?))
}

#[derive(Debug, Deserialize)]
struct ArtifactsQuery {
    workspace: Option<u32>,
    mate: Option<String>,
}

async fn artifacts(
    State(core): State<Arc<Core>>,
    Query(q): Query<ArtifactsQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.artifacts(q.workspace, q.mate.as_deref())?))
}

async fn artifact(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.artifact(&id)?))
}

async fn delete_artifact(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.delete_artifact(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn restore_artifact(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<RestoreArtifact>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.restore_artifact(&id, body.version)?))
}

#[derive(Debug, Deserialize)]
struct PrototypesQuery {
    workspace: u32,
}

/// A project's Prototypes board (core/prototypes.rs).
async fn prototypes(
    State(core): State<Arc<Core>>,
    Query(q): Query<PrototypesQuery>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.prototypes(q.workspace)?))
}

async fn new_prototypes(
    State(core): State<Arc<Core>>,
    Json(body): Json<NewPrototypes>,
) -> ApiResult<impl IntoResponse> {
    Ok((StatusCode::CREATED, Json(core.new_prototypes(&body)?)))
}

async fn pin_prototype(
    State(core): State<Arc<Core>>,
    Json(body): Json<PinPrototype>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.pin_prototype(&body)?))
}

async fn patch_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<PatchPrototype>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.patch_prototype(&id, &body)?))
}

async fn delete_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.delete_prototype(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn change_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<ChangePrototype>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.change_prototype(&id, &body)?))
}

async fn stop_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.stop_prototype(&id)?))
}

async fn restore_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<RestoreArtifact>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.restore_prototype(&id, body.version)?))
}

async fn copy_prototype(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<CopyPrototype>,
) -> ApiResult<impl IntoResponse> {
    Ok((
        StatusCode::CREATED,
        Json(core.copy_prototype(&id, body.version)?),
    ))
}

/// The owner lets an artifact's page do something (docs/ARTIFACTS-PHASE-3.md,
/// C8). Answers the artifact after.
async fn grant_artifact(
    State(core): State<Arc<Core>>,
    Path((id, grant)): Path<(String, ArtifactGrant)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.grant_artifact(&id, grant)?))
}

async fn revoke_artifact(
    State(core): State<Arc<Core>>,
    Path((id, grant)): Path<(String, ArtifactGrant)>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.revoke_artifact(&id, grant)?))
}

async fn artifact_state(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let state = core.artifact_state(&id)?;
    Ok(Json(ArtifactState { state }))
}

async fn set_artifact_state(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<SetArtifactState>,
) -> ApiResult<impl IntoResponse> {
    let state = core.set_artifact_state(&id, &body.key, body.value)?;
    Ok(Json(ArtifactState { state }))
}

async fn page_message(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<PageMessage>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.page_message(&id, &body.text)?))
}

async fn edit_artifact(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<EditArtifact>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.edit_artifact(&id, body.base, &body.text)?))
}

async fn artifact_comments(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.artifact_comments(&id)?))
}

async fn add_artifact_comment(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(body): Json<AddComment>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.add_artifact_comment(&id, &body)?))
}

/// A page or a diagram rendered as a mate's `preview` tool renders it.
async fn render(Json(req): Json<RenderIn>) -> ApiResult<impl IntoResponse> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&req.data_b64)
        .map_err(|_| CoreError::BadRequest("data_b64 is not valid base64".into()))?;
    let answer = crate::preview::render(crate::preview::helper(), &req.name, &bytes, req.theme)
        .await
        .map_err(CoreError::BadRequest)?;
    Ok(Json(answer))
}

#[derive(Debug, Deserialize)]
struct ChangesQuery {
    from: u32,
    to: u32,
}

/// JSON, not plain text, so both apps read it with the decoder they use for
/// every other route.
async fn artifact_changes(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(q): Query<ChangesQuery>,
) -> ApiResult<impl IntoResponse> {
    let diff = core.artifact_changes(&id, q.from, q.to)?;
    Ok(Json(ArtifactChanges {
        from: q.from,
        to: q.to,
        diff,
    }))
}

/// A version's bytes, to show in place. A mate wrote them, so a page or an
/// SVG opened directly runs sandboxed, with no script and its own origin.
async fn artifact_raw(
    State(core): State<Arc<Core>>,
    Path((id, n)): Path<(String, u32)>,
) -> ApiResult<Response> {
    let (name, path) = core.artifact_file(&id, n)?;
    let data = tokio::fs::read(path).await?;
    // Every artifact that isn't a known image is text.
    let ct = match content_type(&name) {
        "application/octet-stream" => "text/plain; charset=utf-8",
        t => t,
    };
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, ct)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, "sandbox")
        .header(header::CONTENT_DISPOSITION, "inline")
        .body(Body::from(data))
        .unwrap())
}

/// How the owner rated a mate's reply, from the app or the phone.
async fn rate_message(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::RateMessage>,
) -> ApiResult<Json<ttyl_api::api::MessageView>> {
    Ok(Json(core.rate_message(&id, req.rating)?))
}

/// One of a message's attachments, so the phone can show what the owner
/// attached on the Mac.
async fn message_attachment(
    State(core): State<Arc<Core>>,
    Path((id, n)): Path<(String, usize)>,
) -> ApiResult<Response> {
    let (name, path) = core.message_attachment(&id, n)?;
    download(&name, &path).await
}

async fn download(name: &str, path: &std::path::Path) -> ApiResult<Response> {
    let data = tokio::fs::read(path).await?;
    let safe = name.replace(['"', '\\', '\r', '\n'], "_");
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, content_type(name))
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe}\""),
        )
        .body(Body::from(data))
        .unwrap())
}

#[derive(Debug, Deserialize)]
struct StreamQuery {
    /// The `epoch` and last `seq` a reconnecting client saw.
    epoch: Option<String>,
    since: Option<u64>,
}

async fn remote(State(core): State<Arc<Core>>) -> Result<Json<RemoteView>, CoreError> {
    Ok(Json(core.remote()?.view()))
}

async fn locale(State(core): State<Arc<Core>>) -> Json<LocaleView> {
    Json(core.locale())
}

async fn put_locale(
    State(core): State<Arc<Core>>,
    Json(body): Json<PutLocale>,
) -> Result<Json<LocaleView>, CoreError> {
    core.set_locale(&body.locale).map(Json)
}

async fn appearance(State(core): State<Arc<Core>>) -> Json<Appearance> {
    Json(core.appearance())
}

async fn put_appearance(
    State(core): State<Arc<Core>>,
    Json(body): Json<Appearance>,
) -> Result<Json<Appearance>, CoreError> {
    core.set_appearance(body).map(Json)
}

async fn defaults(State(core): State<Arc<Core>>) -> Json<Defaults> {
    Json(core.defaults())
}

async fn put_defaults(
    State(core): State<Arc<Core>>,
    Json(body): Json<Defaults>,
) -> Result<Json<Defaults>, CoreError> {
    core.set_defaults(body).map(Json)
}

/// `ttyl app …`: relayed on the stream for the desktop app to run.
async fn app_action(State(core): State<Arc<Core>>, Json(action): Json<AppAction>) -> StatusCode {
    let _ = core.event_sender().send(StreamEvent::AppAction { action });
    StatusCode::NO_CONTENT
}

async fn put_remote(
    State(core): State<Arc<Core>>,
    Json(body): Json<PutRemote>,
) -> Result<Json<RemoteView>, CoreError> {
    Ok(Json(core.remote()?.set_enabled(body.enabled)))
}

/// A phone's pairing code with no body, a host's with `{"kind":"host"}`.
async fn remote_pair(
    State(core): State<Arc<Core>>,
    body: axum::body::Bytes,
) -> Result<Json<RemoteView>, CoreError> {
    // The app's Phone page sends no body, with or without a JSON
    // content type.
    let kind = if body.iter().all(u8::is_ascii_whitespace) {
        ttyl_api::api::DeviceKind::Phone
    } else {
        serde_json::from_slice::<ttyl_api::api::StartPairing>(&body)
            .map_err(|e| CoreError::BadRequest(format!("bad pairing request: {e}")))?
            .kind
    };
    core.remote()?
        .start_pairing(kind)
        .map(Json)
        .map_err(CoreError::BadRequest)
}

#[derive(Debug, Deserialize)]
struct KindQuery {
    #[serde(default)]
    kind: ttyl_api::api::DeviceKind,
}

/// Closes the phone's code, or the host's with `?kind=host`.
async fn remote_unpair(
    State(core): State<Arc<Core>>,
    Query(q): Query<KindQuery>,
) -> Result<Json<RemoteView>, CoreError> {
    Ok(Json(core.remote()?.cancel_pairing(q.kind)))
}

/// This ttyld as a host (docs/HOSTS.md): load, memory, agents, mates.
/// Reading the counters runs commands: off the async threads.
async fn host(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.host())
        .await
        .map_err(|e| CoreError::Internal(e.into()))?;
    Ok(Json(view))
}

async fn patch_host(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::PatchHostSettings>,
) -> ApiResult<impl IntoResponse> {
    core.set_host_settings(req)?;
    host(State(core)).await
}

fn hosts_of(core: &Core) -> ApiResult<&Arc<crate::federation::Hosts>> {
    core.hosts()
        .ok_or_else(|| CoreError::NotFound("no hosts are set up here".into()))
}

async fn hosts(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    Ok(Json(hosts_of(&core)?.list()))
}

async fn add_host(
    State(core): State<Arc<Core>>,
    Json(req): Json<ttyl_api::api::AddHost>,
) -> ApiResult<impl IntoResponse> {
    let peer = hosts_of(&core)?.add(req).await?;
    core.host_audit("host_added", &peer.id, None, &peer.name);
    Ok((StatusCode::CREATED, Json(peer)))
}

#[derive(Deserialize)]
struct AuditQuery {
    limit: Option<u32>,
}

/// The hosts audit for Settings › Hosts, newest first.
async fn hosts_audit(
    State(core): State<Arc<Core>>,
    Query(q): Query<AuditQuery>,
) -> impl IntoResponse {
    Json(core.host_audit_log(q.limit.unwrap_or(100).min(500)))
}

async fn patch_peer(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::PatchHost>,
) -> ApiResult<impl IntoResponse> {
    let renamed = req.name.as_deref().map(str::trim).map(str::to_string);
    let settings = [
        req.mode.map(|m| match m {
            ttyl_api::api::HostMode::Always => "always".to_string(),
            ttyl_api::api::HostMode::WhenIdle => "when_idle".to_string(),
            ttyl_api::api::HostMode::Manual => "manual".to_string(),
        }),
        req.max_mates.map(|n| format!("max {n}")),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(", ");
    let peer = hosts_of(&core)?.patch(&id, req).await?;
    if let Some(name) = renamed {
        core.host_audit("host_renamed", &id, None, &name);
    }
    if !settings.is_empty() {
        core.host_audit("host_settings", &id, None, &settings);
    }
    Ok(Json(peer))
}

async fn remove_peer(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let hosts = hosts_of(&core)?;
    let name = hosts
        .list()
        .into_iter()
        .find(|p| p.id == id)
        .map(|p| p.name)
        .unwrap_or_default();
    hosts.remove(&id).await?;
    core.host_audit("host_removed", &id, None, &name);
    Ok(StatusCode::NO_CONTENT)
}

async fn remote_device(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> Result<Json<RemoteView>, CoreError> {
    core.remote()?
        .remove_device(&id)
        .map(Json)
        .map_err(CoreError::NotFound)
}

async fn stream(
    ws: WebSocketUpgrade,
    Query(q): Query<StreamQuery>,
    State(core): State<Arc<Core>>,
    device: Option<axum::Extension<crate::remote::DeviceAuth>>,
) -> Response {
    let revoked = device.map(|d| d.0.revoked);
    ws.on_upgrade(move |socket| pump(socket, core, q, revoked))
}

/// `hello`, then the missed events or a snapshot, then live events.
async fn pump(
    mut socket: WebSocket,
    core: Arc<Core>,
    q: StreamQuery,
    mut revoked: Option<tokio::sync::watch::Receiver<bool>>,
) {
    use crate::stream::Start;
    let text = |ev: &ttyl_api::api::StreamEvent| {
        Message::Text(serde_json::to_string(ev).expect("events serialize").into())
    };
    let journal = Arc::clone(core.journal());
    let resume = match (&q.epoch, q.since) {
        (Some(e), Some(s)) => Some((e.as_str(), s)),
        _ => None,
    };
    let (mut hello, mut start, mut rx) = journal.attach(resume);
    loop {
        // (Re)start: hello, then catch up.
        let mut last = match &hello {
            ttyl_api::api::StreamEvent::Hello { seq, .. } => *seq,
            _ => 0,
        };
        if socket.send(text(&hello)).await.is_err() {
            return;
        }
        match start {
            Start::Resume(missed) => {
                for ev in missed {
                    if socket
                        .send(Message::Text(ev.json.clone().into()))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            }
            Start::Fresh => {
                if socket.send(text(&core.snapshot())).await.is_err() {
                    return;
                }
            }
        }
        loop {
            tokio::select! {
                ev = rx.recv() => match ev {
                    Ok(ev) => {
                        if ev.seq <= last {
                            continue;
                        }
                        last = ev.seq;
                        if socket.send(Message::Text(ev.json.clone().into())).await.is_err() {
                            return;
                        }
                    }
                    Err(RecvError::Lagged(_)) => break,
                    Err(RecvError::Closed) => return,
                },
                msg = socket.recv() => match msg {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                    _ => {}
                },
                // A paired device that was removed: close at once.
                _ = async {
                    match revoked.as_mut() {
                        Some(r) => { let _ = r.wait_for(|gone| *gone).await; }
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    let _ = socket.send(Message::Close(None)).await;
                    return;
                }
            }
        }
        // Fell behind: start over with a fresh hello and snapshot.
        (hello, start, rx) = journal.attach(None);
    }
}

// ---- session terminals (terms.rs) -----------------------------------------

async fn list_terms(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.list_terms(&id)?))
}

async fn open_term(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::OpenTerm>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.open_term(&id, &req, "owner"))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

async fn list_workspace_terms(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    Ok(Json(core.list_workspace_terms(n)?))
}

async fn open_workspace_term(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Json(req): Json<ttyl_api::api::OpenTerm>,
) -> ApiResult<impl IntoResponse> {
    let view = tokio::task::spawn_blocking(move || core.open_workspace_term(n, &req))
        .await
        .map_err(|e| CoreError::Internal(e.into()))??;
    Ok(Json(view))
}

async fn close_term(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    core.close_term(&id)?;
    Ok(StatusCode::NO_CONTENT)
}

fn term_of(core: &Core, id: &str) -> Result<Arc<crate::terms::Term>, CoreError> {
    core.terms
        .get(id)
        .map_err(|e| CoreError::NotFound(e.to_string()))
}

async fn term_input(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::TermInput>,
) -> ApiResult<impl IntoResponse> {
    let term = term_of(&core, &id)?;
    tokio::task::spawn_blocking(move || term.write(req.data.as_bytes()))
        .await
        .map_err(|e| CoreError::Internal(e.into()))?
        .map_err(CoreError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn resize_term(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Json(req): Json<ttyl_api::api::ResizeTerm>,
) -> ApiResult<impl IntoResponse> {
    term_of(&core, &id)?
        .resize(req.cols, req.rows)
        .map_err(|e| CoreError::BadRequest(e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

/// The terminal's bytes both ways: on connect, the scrollback as one
/// binary frame, then output as it comes. Text or binary frames from the
/// client are typed into the terminal.
async fn term_io(
    ws: WebSocketUpgrade,
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<Response> {
    let term = term_of(&core, &id)?;
    Ok(ws.on_upgrade(move |socket| term_pump(socket, term)))
}

async fn term_pump(mut socket: WebSocket, term: Arc<crate::terms::Term>) {
    let (back, mut rx) = term.attach();
    if !back.is_empty() && socket.send(Message::Binary(back.into())).await.is_err() {
        return;
    }
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Ok(chunk) => {
                    if socket.send(Message::Binary(chunk.to_vec().into())).await.is_err() {
                        return;
                    }
                }
                // A slow client missed output: it still gets what comes next.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let term = term.clone();
                    let _ = tokio::task::spawn_blocking(move || term.write(t.as_bytes())).await;
                }
                Some(Ok(Message::Binary(b))) => {
                    let term = term.clone();
                    let _ = tokio::task::spawn_blocking(move || term.write(&b)).await;
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                _ => {}
            },
        }
    }
}

/// The browser panel: the workspace's shown tab as JSON page messages and
/// JPEG frames (browser/view.rs), and the person's input on it back. Input
/// runs in order; a load runs beside it, so a slow page doesn't hold up
/// the clicks after it.
async fn browser_view(
    ws: WebSocketUpgrade,
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> Response {
    ws.on_upgrade(move |socket| browser_pump(socket, core, n))
}

/// The workspace's browser tabs alone, with no screencast started: the
/// side panel's Browser surface polls this to show mates' `browser_open`
/// tabs in its own strip.
async fn browser_tabs(State(core): State<Arc<Core>>, Path(n): Path<u32>) -> impl IntoResponse {
    Json(core.browsers().tabs(n).await)
}

async fn browser_pump(mut socket: WebSocket, core: Arc<Core>, n: u32) {
    let (first, mut rx) = core.browsers().watch(n).await;
    let (itx, mut irx) = tokio::sync::mpsc::unbounded_channel::<crate::browser::ViewIn>();
    let c = core.clone();
    let inputs = tokio::spawn(async move {
        while let Some(input) = irx.recv().await {
            if let Err(e) = c.browsers().input(n, input).await {
                tracing::debug!(n, "browser input: {e}");
            }
        }
    });
    let mut live = true;
    for m in first {
        if socket.send(Message::Text(m.as_ref().into())).await.is_err() {
            live = false;
            break;
        }
    }
    while live {
        tokio::select! {
            out = rx.recv() => match out {
                Ok(m) => live = socket.send(Message::Text(m.as_ref().into())).await.is_ok(),
                // A slow panel skips the frames it missed.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => live = false,
            },
            msg = socket.recv() => match msg {
                Some(Ok(Message::Text(t))) => {
                    let Ok(input) = serde_json::from_str::<crate::browser::ViewIn>(&t) else { continue };
                    if input.loads() {
                        let c = core.clone();
                        tokio::spawn(async move {
                            if let Err(e) = c.browsers().input(n, input).await {
                                tracing::debug!(n, "browser load: {e}");
                            }
                        });
                    } else {
                        let _ = itx.send(input);
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => live = false,
                _ => {}
            },
        }
    }
    // The panel left: its queued input goes with it, and the cast stops now.
    inputs.abort();
    drop(rx);
    core.browsers().unwatch(n).await;
}

/// A running step's output, read-only: on connect, the tail ttyld kept as
/// one binary frame (none when it printed nothing yet), then output as it
/// comes. Opened while the step's row is open, closed with it.
async fn step_output(
    ws: WebSocketUpgrade,
    State(core): State<Arc<Core>>,
    Path((mate_id, step)): Path<(String, String)>,
) -> ApiResult<Response> {
    let out = core.step_output(&mate_id, &step)?;
    Ok(ws.on_upgrade(move |mut socket| async move {
        let (back, mut rx) = out.attach();
        // Held only by ttyld's list from here, so a step it drops closes
        // the viewers it had.
        drop(out);
        // A viewer that falls behind skips ahead to new output, unmarked,
        // as terminals do.
        if !back.is_empty() && socket.send(Message::Binary(back.into())).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                chunk = rx.recv() => match chunk {
                    Ok(chunk) => {
                        if socket.send(Message::Binary(chunk.to_vec().into())).await.is_err() {
                            return;
                        }
                    }
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => return,
                },
                msg = socket.recv() => match msg {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                    _ => {}
                },
            }
        }
    }))
}

/// A downloaded file's media type, by its name, so a client can show it.
fn content_type(name: &str) -> &'static str {
    crate::core::known_content_type(name).unwrap_or("application/octet-stream")
}

/// The daily budgets set, and today's spend against them (#825).
async fn budget(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.budget())
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Sets or clears one budget row.
async fn put_budget(
    State(core): State<Arc<Core>>,
    Json(cap): Json<ttyl_api::api::BudgetCap>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.put_budget(cap))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Lets a mate paused for its budget carry on until the day ends.
async fn resume_mate_budget(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.resume_budget(Some(&id), None))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Lets every mate of a workspace paused for a budget carry on until the day ends.
async fn resume_workspace_budget(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.resume_budget(None, Some(n)))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Every memory cap set (#825).
async fn mem_caps(State(core): State<Arc<Core>>) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.mem_caps())
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}

/// Sets or clears one memory cap row.
async fn put_mem_cap(
    State(core): State<Arc<Core>>,
    Json(cap): Json<ttyl_api::api::MemCap>,
) -> ApiResult<impl IntoResponse> {
    let out = tokio::task::spawn_blocking(move || core.put_mem_cap(cap))
        .await
        .map_err(|e| crate::core::CoreError::Internal(e.into()))??;
    Ok(Json(out))
}
