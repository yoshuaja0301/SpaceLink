//! `/api/models*`: the AI models somebody connected, and answers from the notes.

use std::sync::Arc;

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::{Method, Response};
use serde_json::{Map, Value, json};

use super::api::{ApiRequest, wait_for_the_drive};
use super::auth::parse_object;
use super::body::{BodyError, read_body};
use super::caller::Opened;
use super::response::{ApiError, ChannelBody, respond, send_json};
use super::{BoxError, ResponseBody};
use crate::access;
use crate::common::ServerState;
use crate::common::js::stringify;
use crate::feed::VaultContext;
use crate::models::{Asker, Asking, Failed, Later, ModelError, Refusal};

const LARGEST_BODY: usize = 64 * 1024;

impl From<ApiError> for Failed {
    fn from(error: ApiError) -> Failed {
        match error {
            ApiError::KeysUnread(message) => Failed::Keys(message),
            ApiError::Vault(error) if error.is_deliberate() => Refusal::new(error.status(), error.message()).into(),
            ApiError::Unauthorized(message) => Refusal::new(401, message).into(),
            other => Failed::Internal(other.message().to_string()),
        }
    }
}

impl Asker for Opened {
    fn as_of_now(&self) -> Later<'_, Result<access::Caller, Failed>> {
        Box::pin(async { Ok(self.asks_now().await?) })
    }
}

/// The answer to somebody whose wish came to nothing.
pub(super) fn told(failed: Failed) -> Result<Response<ResponseBody>, ApiError> {
    match failed {
        Failed::Refused(refusal) => Ok(send_json(refusal.status, stringify(&refusal.to_json()), &refusal.headers)),
        Failed::Model(ModelError { why, message }) => {
            Ok(send_json(502, stringify(&json!({ "why": why.word(), "error": message })), &[]))
        }
        Failed::Keys(message) => Err(ApiError::KeysUnread(message)),
        Failed::Internal(message) => Err(ApiError::Internal(message)),
    }
}

/// What was sent, which has to be a JSON object. Nothing at all counts as an empty one.
async fn object_of<B>(body: B) -> Result<Map<String, Value>, Refusal>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let no_json = || Refusal::new(400, "The request body is not valid JSON.");
    let raw = match read_body(body, LARGEST_BODY).await {
        Ok(raw) => raw,
        // The rest of it is still on the connection, where the next request would begin.
        Err(BodyError::TooLarge) => {
            let headers = vec![("connection", "close".to_string())];
            return Err(Refusal { headers, ..Refusal::new(413, "That request is too large.") });
        }
        // Nobody is there to hear it.
        Err(BodyError::Failed(_)) => return Err(no_json()),
    };
    let said = parse_object(&raw).ok_or_else(no_json)?;
    said.ok_or_else(|| Refusal::new(400, "The request body must be a JSON object."))
}

/// The same, for what changes something or asks a model: whoever took their time to send
/// it may come too late.
async fn wish_of<B>(state: &ServerState, body: B) -> Result<Map<String, Value>, Refusal>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let wish = object_of(body).await?;
    state.models.refuse_change()?;
    Ok(wish)
}

/// `None` for what is not one of its endpoints.
pub(super) async fn models<B>(
    request: &ApiRequest<'_>,
    body: B,
    context: &Arc<VaultContext>,
    caller: &access::Caller,
) -> Result<Option<Response<ResponseBody>>, ApiError>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let pathname = request.target.pathname.as_str();
    let Some(rest) = pathname.strip_prefix("/api/models").filter(|rest| rest.is_empty() || rest.starts_with('/'))
    else {
        return Ok(None);
    };
    // The others are about no note, so a folder that is not there keeps nobody from them.
    if rest == "/ask" {
        wait_for_the_drive(request, context).await?;
    }
    if !request.state.models.is_on() {
        return Ok(None);
    }
    match answered(request, rest, body, context, caller).await {
        Ok(answer) => Ok(answer),
        Err(failed) => told(failed).map(Some),
    }
}

async fn answered<B>(
    request: &ApiRequest<'_>,
    rest: &str,
    body: B,
    context: &Arc<VaultContext>,
    caller: &access::Caller,
) -> Result<Option<Response<ResponseBody>>, Failed>
where
    B: hyper::body::Body<Data = Bytes> + Send + Unpin + 'static,
    B::Error: Into<BoxError>,
{
    let state: &Arc<ServerState> = request.state;
    let models = &state.models;
    let asker = || {
        Arc::new(Opened {
            state: Arc::clone(state),
            context: Arc::clone(context),
            credential: request.credential.to_string(),
            headers: request.headers.clone(),
            caller: caller.clone(),
        })
    };
    let asking =
        || Asking { state: Arc::clone(state), caller: caller.clone(), asker: asker(), gone: request.gone.clone() };
    let ok = |status, said: &Value| Ok(Some(send_json(status, stringify(said), &[])));
    let settings = async || ok(200, &models.state_for(state, caller).await?);
    let others_may_not = |is_change| models.refuse_others(caller, is_change);

    let id = rest.strip_prefix("/connections/").unwrap_or_default();
    let (id, list) = id.strip_suffix("/models").map_or((id, false), |id| (id, true));
    let is_id = !id.is_empty() && !id.contains('/');
    match (request.method, rest) {
        (&Method::GET, "") => settings().await,
        (&Method::POST, "") => {
            others_may_not(true).await?;
            models.change_settings(asking(), &wish_of(state, body).await?).await?;
            settings().await
        }
        (&Method::POST, "/connections") => {
            others_may_not(true).await?;
            ok(201, &models.connect(asking(), &wish_of(state, body).await?).await?)
        }
        (&Method::POST, "/try") => {
            others_may_not(true).await?;
            ok(200, &models.try_model(&asking(), &wish_of(state, body).await?).await?)
        }
        (&Method::GET, "/use") => {
            others_may_not(false).await?;
            ok(200, &models.use_of(request.target.get("days")).await?)
        }
        (&Method::POST, "/ask") => {
            models.refuse_question(caller).await?;
            let body = wish_of(state, body).await?;
            let answer = models.answer(asking(), context, &body).await?;
            let headers = [
                ("content-type", "text/event-stream; charset=utf-8".to_string()),
                ("cache-control", "no-store".to_string()),
                ("x-accel-buffering", "no".to_string()),
            ];
            Ok(Some(respond(200, &headers, ChannelBody::new(answer).boxed())))
        }
        (&Method::GET, _) if is_id && list => {
            others_may_not(false).await?;
            ok(200, &models.models_of(id).await?)
        }
        (&Method::POST, _) if is_id && !list => {
            others_may_not(true).await?;
            // Said before the body has come.
            models.connection_by(id).await?;
            models.change_connection(asking(), id, &wish_of(state, body).await?).await?;
            settings().await
        }
        (&Method::DELETE, _) if is_id && !list => {
            others_may_not(true).await?;
            models.disconnect(asking(), id).await?;
            settings().await
        }
        _ => Ok(None),
    }
}
