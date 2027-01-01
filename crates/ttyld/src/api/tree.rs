use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::Json;
use serde::Deserialize;
use ttyl_api::api::{FileRead, StudioView, TreeView};

use super::{ApiResult, Core, CoreError};

#[derive(Deserialize)]
pub(super) struct TreeQuery {
    #[serde(default)]
    path: String,
}

pub(super) async fn mate_tree(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(query): Query<TreeQuery>,
) -> ApiResult<Json<TreeView>> {
    blocking(move || core.mate_tree_roots(&id)?.list(query.path)).await
}

pub(super) async fn mate_read(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
    Query(query): Query<TreeQuery>,
) -> ApiResult<Json<FileRead>> {
    blocking(move || core.mate_tree_roots(&id)?.read(query.path)).await
}

pub(super) async fn workspace_tree(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Query(query): Query<TreeQuery>,
) -> ApiResult<Json<TreeView>> {
    blocking(move || core.workspace_tree_roots(n)?.list(query.path)).await
}

pub(super) async fn workspace_read(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
    Query(query): Query<TreeQuery>,
) -> ApiResult<Json<FileRead>> {
    blocking(move || core.workspace_tree_roots(n)?.read(query.path)).await
}

pub(super) async fn mate_studio(
    State(core): State<Arc<Core>>,
    Path(id): Path<String>,
) -> ApiResult<Json<StudioView>> {
    blocking(move || Ok(core.mate_tree_roots(&id)?.studio())).await
}

pub(super) async fn workspace_studio(
    State(core): State<Arc<Core>>,
    Path(n): Path<u32>,
) -> ApiResult<Json<StudioView>> {
    blocking(move || Ok(core.workspace_tree_roots(n)?.studio())).await
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> ApiResult<T> + Send + 'static,
) -> ApiResult<Json<T>> {
    Ok(Json(
        tokio::task::spawn_blocking(task)
            .await
            .map_err(|error| CoreError::Internal(error.into()))??,
    ))
}
