use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use std::{
    collections::VecDeque,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

pub const SCHEME: &str = "t2e-page";
const KEPT: usize = 64;
const PIECE: u64 = 2 * 1024 * 1024;
const SEGMENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

struct Site {
    token: String,
    root: PathBuf,
    home: PathBuf,
}
pub(crate) struct Sites(Mutex<VecDeque<Site>>);
pub(crate) static SITES: Sites = Sites::new();

pub(crate) struct Reply {
    pub status: u16,
    pub mime: &'static str,
    pub range: Option<String>,
    pub body: Vec<u8>,
}
impl Reply {
    fn empty(status: u16, range: Option<String>) -> Self {
        Self {
            status,
            mime: "text/plain; charset=utf-8",
            range,
            body: Vec::new(),
        }
    }
}

enum Span {
    Whole,
    Part(u64, u64),
    Beyond,
}
fn span(range: Option<&str>, total: u64) -> Span {
    let Some((from, to)) = range
        .and_then(|range| range.strip_prefix("bytes="))
        .and_then(|range| range.split_once('-'))
    else {
        return Span::Whole;
    };
    let last = total.saturating_sub(1);
    let (start, end) = match (from.parse::<u64>(), to.parse::<u64>()) {
        (Ok(start), Ok(end)) => (start, end.min(last)),
        (Ok(start), Err(_)) if to.is_empty() => (start, last),
        (Err(_), Ok(tail)) if from.is_empty() => (total.saturating_sub(tail), last),
        _ => return Span::Whole,
    };
    if total == 0 || start > end {
        return Span::Beyond;
    }
    Span::Part(start, end.min(start + PIECE - 1))
}

fn mime(path: &Path) -> &'static str {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    if let Some(media) = crate::storage::media::mime(name) {
        return media;
    }
    let ext = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        "xml" => "application/xml",
        "pdf" => "application/pdf",
        "vtt" => "text/vtt; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

fn read(path: &Path, range: Option<&str>) -> std::io::Result<Reply> {
    let mut file = File::open(path)?;
    let total = file.metadata()?.len();
    let (status, start, len) = match span(range, total) {
        Span::Whole => (200, 0, total),
        Span::Part(start, end) => (206, start, end - start + 1),
        Span::Beyond => return Ok(Reply::empty(416, Some(format!("bytes */{total}")))),
    };
    file.seek(SeekFrom::Start(start))?;
    let mut body = Vec::new();
    file.take(len).read_to_end(&mut body)?;
    let end = (start + body.len() as u64).saturating_sub(1);
    Ok(Reply {
        status,
        mime: mime(path),
        range: (status == 206).then(|| format!("bytes {start}-{end}/{total}")),
        body,
    })
}

impl Sites {
    pub(crate) const fn new() -> Self {
        Self(Mutex::new(VecDeque::new()))
    }
    fn list(&self) -> std::sync::MutexGuard<'_, VecDeque<Site>> {
        self.0.lock().unwrap_or_else(|held| held.into_inner())
    }
    pub(crate) fn open(&self, root: &Path, home: &Path) -> String {
        let mut sites = self.list();
        let known = sites
            .iter()
            .position(|site| site.root == root && site.home == home)
            .and_then(|at| sites.remove(at));
        let site = known.unwrap_or_else(|| Site {
            token: uuid::Uuid::new_v4().simple().to_string(),
            root: root.into(),
            home: home.into(),
        });
        let token = site.token.clone();
        sites.push_back(site);
        while sites.len() > KEPT {
            sites.pop_front();
        }
        token
    }
    fn find(&self, token: &str, path: &str) -> Option<PathBuf> {
        let wanted = Path::new(path.trim_start_matches('/'));
        if !wanted
            .components()
            .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        {
            return None;
        }
        let places = {
            let sites = self.list();
            let site = sites.iter().find(|site| site.token == token)?;
            [site.root.join(wanted), site.home.join(wanted)]
        };
        places.into_iter().find_map(|place| {
            let file = if place.is_dir() {
                place.join("index.html")
            } else {
                place
            };
            file.is_file().then_some(file)
        })
    }
    pub(crate) fn serve(&self, token: &str, path: &str, range: Option<&str>) -> Reply {
        self.find(token, path)
            .and_then(|file| read(&file, range).ok())
            .unwrap_or_else(|| Reply::empty(404, None))
    }
}

pub(crate) fn path_of(file: &Path) -> String {
    file.components()
        .filter_map(|part| match part {
            Component::Normal(name) => Some(name.to_string_lossy()),
            _ => None,
        })
        .map(|name| utf8_percent_encode(&name, SEGMENT).to_string())
        .collect::<Vec<_>>()
        .join("/")
}
pub(crate) fn address(token: &str, path: &str) -> String {
    format!("{SCHEME}://{token}/{path}")
}
pub fn is_address(url: &url::Url) -> bool {
    url.scheme() == SCHEME && url.username().is_empty() && url.password().is_none()
}
pub fn answer(
    webview: &str,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::header;
    let uri = request.uri();
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|range| range.to_str().ok());
    let reply = match percent_decode_str(uri.path()).decode_utf8() {
        Ok(path) if webview == "main" => SITES.serve(uri.host().unwrap_or_default(), &path, range),
        _ => Reply::empty(404, None),
    };
    let mut response = tauri::http::Response::builder()
        .status(reply.status)
        .header(header::CONTENT_TYPE, reply.mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes");
    if let Some(range) = &reply.range {
        response = response.header(header::CONTENT_RANGE, range);
    }
    response.body(reply.body).unwrap_or_default()
}

#[cfg(test)]
#[path = "pages_tests.rs"]
mod tests;
