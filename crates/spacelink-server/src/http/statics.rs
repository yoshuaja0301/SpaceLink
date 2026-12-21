//! The built web app for every pathname outside `/api/` (http.md §7), with the
//! port's fixes for the SPA fallback's type and caching (§14 fixes 1-2).

use std::path::Path;

use hyper::Response;

use super::ResponseBody;

/// `serveStatic(pathname, response, distDir)`: the file, the shell, the 400 for
/// an undecodable address, or the 404 for an app that was never built. Any
/// method. `pathname` is the router's normalised pathname.
pub(super) async fn serve_static(dist_dir: &Path, pathname: &str) -> Response<ResponseBody> {
    let _ = (dist_dir, pathname);
    todo!("http: http.md §7")
}
