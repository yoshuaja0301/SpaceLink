//! The built web app for every pathname outside `/api/` (http.md §7), with the
//! right type and caching for the SPA fallback (§14 fixes 1-2).

use std::path::{Path, PathBuf};

use hyper::Response;

use super::ResponseBody;
use super::response::{content_type_for, extname, full, respond, send_error};

/// What a decoded address names inside `dist/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Mapped {
    /// A file to try, as segments under the dist root.
    File(Vec<String>),
    /// The app shell: `/`, the root folder itself, anything that climbs out of
    /// dist, and any name no disk could hold.
    Shell,
}

/// `decodeURIComponent(pathname)`: `None` for a `%` not followed by two hex
/// digits, and for bytes that are not UTF-8 (`%FF`, the overlong `%C0%80`, an
/// encoded surrogate), which is where JavaScript throws `URIError`.
pub(super) fn decode_uri_component(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            let hex = std::str::from_utf8(hex).ok()?;
            if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Maps a decoded address onto dist (http.md §7.1 and its port guidance): split
/// on `/` and `\`, drop empty and `.` segments, resolve `..`, and treat a climb
/// above the root as outside, which gets the shell. A segment holding `:` or
/// NUL (drive letters, alternate data streams), or naming a Windows device,
/// cannot be a file there; it is looked up as nothing, which also gets the shell.
pub(super) fn map_path(decoded: &str) -> Mapped {
    if decoded == "/" {
        return Mapped::Shell;
    }
    let mut segments: Vec<String> = Vec::new();
    for segment in decoded.split(['/', '\\']) {
        match segment {
            "" | "." => {}
            ".." => {
                if segments.pop().is_none() {
                    return Mapped::Shell;
                }
            }
            name => {
                if !usable_name(name) {
                    return Mapped::Shell;
                }
                segments.push(name.to_string());
            }
        }
    }
    if segments.is_empty() { Mapped::Shell } else { Mapped::File(segments) }
}

/// Whether a file of this name could exist in dist on this system.
fn usable_name(name: &str) -> bool {
    usable_on(name, cfg!(windows))
}

/// [`usable_name`] for Windows or for any other system. On Windows the vault's
/// own rule decides: names that end in a dot or a space (Windows drops them,
/// so `index.html.` would open `index.html` under another name), the
/// characters Windows refuses, and device names with any extension, `CONIN$`,
/// `CONOUT$` and `COM¹`-`LPT³` among them, which open devices.
fn usable_on(name: &str, windows: bool) -> bool {
    !name.contains([':', '\0']) && !(windows && crate::vault::windows_refuses(name))
}

/// No other website may show the app in a frame and lay something over it. The
/// app itself may: that is how it shows a PDF. The second is for browsers that do
/// not know the first.
///
/// The rest of the policy is a second wall behind the cleaning of notes: should
/// a script ever get through that, the browser does not run it. Styles stay
/// free, as the editor, formulas and somebody's own look need them.
///
/// The third takes the window away from a website that has opened the app in it.
/// It could count the frames there, and a PDF is shown in one: so it learned
/// whether the vault has a file of the name it had put in the link.
const FOR_NO_OTHER_SITE: [(&str, &str); 3] = [
    (
        "content-security-policy",
        "frame-ancestors 'self'; script-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'",
    ),
    ("x-frame-options", "SAMEORIGIN"),
    ("cross-origin-opener-policy", "same-origin"),
];

/// `serveStatic(pathname, response, distDir)`: the file, the shell, the 400 for
/// an undecodable address, or the 404 for an app that was never built. Any
/// method. `pathname` is the router's normalised pathname.
///
/// The shell, when it stands in for a missing file, is sent as `text/html` with
/// `no-cache`, not with the type and year-long caching of the name that was asked
/// for; and only files under `assets/`, which are content-hashed, are cached as
/// immutable (http.md §14 fixes 1-2). A page carries [`FOR_NO_OTHER_SITE`].
pub(super) async fn serve_static(dist_dir: &Path, pathname: &str) -> Response<ResponseBody> {
    let Some(decoded) = decode_uri_component(pathname) else {
        return send_error(400, "That address is not valid.");
    };
    let shell = dist_dir.join("index.html");
    let mut served: Option<(Vec<u8>, PathBuf, bool)> = None;
    if let Mapped::File(segments) = map_path(&decoded) {
        let under_assets = segments.len() > 1 && segments[0] == "assets";
        let target = segments.iter().fold(dist_dir.to_path_buf(), |path, segment| path.join(segment));
        if let Ok(body) = tokio::fs::read(&target).await {
            served = Some((body, target, under_assets));
        }
    }
    let (body, target, under_assets) = match served {
        Some(found) => found,
        None => match tokio::fs::read(&shell).await {
            Ok(body) => (body, shell, false),
            Err(_) => {
                return send_error(
                    404,
                    "The app has not been built yet. Run `npm run build`, then start the server again.",
                );
            }
        },
    };
    let name = target.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let content_type = content_type_for(&extname(&name).to_lowercase());
    let cache =
        if under_assets && !name.ends_with(".html") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let mut headers = vec![
        ("content-type", content_type.to_string()),
        ("content-length", body.len().to_string()),
        ("cache-control", cache.to_string()),
    ];
    if content_type.starts_with("text/html") {
        headers.extend(FOR_NO_OTHER_SITE.map(|(name, value)| (name, value.to_string())));
    }
    respond(200, &headers, full(body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    fn file(segments: &[&str]) -> Mapped {
        Mapped::File(segments.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn decoding_fails_where_decode_uri_component_throws() {
        assert_eq!(decode_uri_component("/a%20b").as_deref(), Some("/a b"));
        assert_eq!(decode_uri_component("/%2F").as_deref(), Some("//"));
        assert_eq!(decode_uri_component("/%e2%82%ac").as_deref(), Some("/€"));
        assert_eq!(decode_uri_component("/%ZZ"), None);
        assert_eq!(decode_uri_component("/%"), None);
        assert_eq!(decode_uri_component("/%4"), None);
        assert_eq!(decode_uri_component("/%FF"), None);
        assert_eq!(decode_uri_component("/%C0%80"), None);
        assert_eq!(decode_uri_component("/%ED%A0%80"), None);
        assert_eq!(decode_uri_component("/%00").as_deref(), Some("/\0"));
    }

    #[test]
    fn addresses_map_into_dist_or_to_the_shell() {
        assert_eq!(map_path("/"), Mapped::Shell);
        assert_eq!(map_path("//"), Mapped::Shell);
        assert_eq!(map_path("///"), Mapped::Shell);
        assert_eq!(map_path("/index.html"), file(&["index.html"]));
        assert_eq!(map_path("//assets/app.js"), file(&["assets", "app.js"]));
        assert_eq!(map_path("/assets\\app.js"), file(&["assets", "app.js"]));
        assert_eq!(map_path("/a/./b/../c.js"), file(&["a", "c.js"]));
        assert_eq!(map_path("/../../etc/passwd"), Mapped::Shell);
        assert_eq!(map_path("/a/../../etc/passwd"), Mapped::Shell);
        assert_eq!(map_path("/a/.."), Mapped::Shell);
        assert_eq!(map_path("/C:/Windows/win.ini"), Mapped::Shell);
        assert_eq!(map_path("/index.html::$DATA"), Mapped::Shell);
        assert_eq!(map_path("/a\0b"), Mapped::Shell);
        assert_eq!(map_path("/.well-known/x"), file(&[".well-known", "x"]));
    }

    #[test]
    fn every_name_windows_opens_as_a_device_is_not_a_file_there() {
        for name in ["CON", "nul.txt", "com1", "CONIN$", "conout$.js", "COM\u{00B9}", "lpt\u{00B3}.css", "index.html."]
        {
            assert!(!usable_on(name, true), "{name}");
            assert!(usable_on(name, false), "{name}");
        }
        for name in ["com0", "console", "COM10", "index.html"] {
            assert!(usable_on(name, true), "{name}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_device_names_are_not_files() {
        assert_eq!(map_path("/CON"), Mapped::Shell);
        assert_eq!(map_path("/nul.txt"), Mapped::Shell);
        assert_eq!(map_path("/com1"), Mapped::Shell);
        assert_eq!(map_path("/index.html."), Mapped::Shell);
        assert_eq!(map_path("/com0"), file(&["com0"]));
        assert_eq!(map_path("/console"), file(&["console"]));
    }

    async fn get(dist: &Path, pathname: &str) -> (u16, String, String, Vec<u8>) {
        let response = serve_static(dist, pathname).await;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes().to_vec();
        assert_eq!(headers["content-length"], body.len().to_string());
        let text = |name: &str| headers.get(name).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
        (status, text("content-type"), text("cache-control"), body)
    }

    fn built_dist() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), "<!doctype html>shell").unwrap();
        std::fs::write(dir.path().join("sw.js"), "self.x=1").unwrap();
        std::fs::write(dir.path().join(".hidden"), "dot").unwrap();
        std::fs::create_dir(dir.path().join("assets")).unwrap();
        std::fs::write(dir.path().join("assets").join("app-abc.js"), "app()").unwrap();
        std::fs::write(dir.path().join("assets").join("APP.CSS"), "a{}").unwrap();
        dir
    }

    #[tokio::test]
    async fn files_shell_and_caching() {
        let dist = built_dist();
        let dist = dist.path();

        let (status, kind, cache, body) = get(dist, "/").await;
        assert_eq!((status, kind.as_str(), cache.as_str()), (200, "text/html; charset=utf-8", "no-cache"));
        assert_eq!(body, b"<!doctype html>shell");

        let (status, kind, cache, body) = get(dist, "/assets/app-abc.js").await;
        assert_eq!(status, 200);
        assert_eq!(kind, "text/javascript; charset=utf-8");
        assert_eq!(cache, "public, max-age=31536000, immutable");
        assert_eq!(body, b"app()");

        // Upper-case extensions are looked up lowercased.
        let (_, kind, _, _) = get(dist, "/assets/APP.CSS").await;
        assert_eq!(kind, "text/css; charset=utf-8");

        // Not content-hashed, so not immutable (fix 2).
        let (_, kind, cache, _) = get(dist, "/sw.js").await;
        assert_eq!((kind.as_str(), cache.as_str()), ("text/javascript; charset=utf-8", "no-cache"));

        // The shell stands in for a missing file with its own type (fix 1).
        for missing in
            ["/some/route", "/missing.js", "/assets/gone.js", "//", "///", "/..%2F..%2Fetc%2Fpasswd", "/assets"]
        {
            let (status, kind, cache, body) = get(dist, missing).await;
            assert_eq!(status, 200, "{missing}");
            assert_eq!(kind, "text/html; charset=utf-8", "{missing}");
            assert_eq!(cache, "no-cache", "{missing}");
            assert_eq!(body, b"<!doctype html>shell", "{missing}");
        }

        // A page is for no other website's frame, and nothing else says so.
        for (pathname, is_page) in [("/", true), ("/gone.png", true), ("/sw.js", false), ("/%ZZ", false)] {
            let response = serve_static(dist, pathname).await;
            for (name, value) in FOR_NO_OTHER_SITE {
                let said = response.headers().get(name).map(|found| found.to_str().unwrap());
                assert_eq!(said, is_page.then_some(value), "{pathname}");
            }
        }

        // Dot-files in dist are served.
        let (status, _, _, body) = get(dist, "/.hidden").await;
        assert_eq!((status, body.as_slice()), (200, &b"dot"[..]));

        // Percent-encoded names are decoded before the lookup.
        let (_, _, _, body) = get(dist, "/assets/app%2Dabc.js").await;
        assert_eq!(body, b"app()");
    }

    #[tokio::test]
    async fn an_undecodable_address_is_400_and_an_unbuilt_app_is_404() {
        let dist = built_dist();
        let response = serve_static(dist.path(), "/%ZZ").await;
        assert_eq!(response.status(), 400);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], br#"{"error":"That address is not valid."}"#);

        let nowhere = dist.path().join("not-built");
        for pathname in ["/", "/index.html", "/x.js"] {
            let response = serve_static(&nowhere, pathname).await;
            assert_eq!(response.status(), 404);
            assert_eq!(response.headers()["cache-control"], "no-store");
            let body = response.into_body().collect().await.unwrap().to_bytes();
            assert_eq!(
                &body[..],
                &br#"{"error":"The app has not been built yet. Run `npm run build`, then start the server again."}"#[..]
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn links_inside_dist_are_followed() {
        let dist = built_dist();
        std::os::unix::fs::symlink(dist.path().join("sw.js"), dist.path().join("linked.js")).unwrap();
        let (status, _, _, body) = get(dist.path(), "/linked.js").await;
        assert_eq!((status, body.as_slice()), (200, &b"self.x=1"[..]));
    }
}
