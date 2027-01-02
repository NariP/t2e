use super::{links, message, open, random_string, read_limited, write_limited, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::Read,
    os::unix::net::UnixStream,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

pub const VERSION: u64 = 1;
pub(super) const FRAME: usize = 1024 * 1024;
const MESSAGE: usize = 8 * 1024 * 1024;
const PART: usize = 32 * 1024;
const REPLY: Duration = Duration::from_secs(35);
pub const OUTDATED: &str = "The T2E Chrome extension in this profile can only open tabs. Open chrome://extensions, press the refresh button on T2E Browser, then try again.";
const LOST: &str = "Extension connection closed. Do not retry changes until you verify the result.";
const LATE: &str = "The extension timed out. The outcome is uncertain. Do not retry changes until you verify the result.";

pub(super) type Key = (PathBuf, String);
type Waiting = Mutex<HashMap<String, mpsc::Sender<Result<Value>>>>;

pub(super) struct Connection {
    writer: open::Channel,
    waiting: Waiting,
    live: AtomicBool,
}

fn connections() -> &'static Mutex<HashMap<Key, Arc<Connection>>> {
    static CONNECTIONS: OnceLock<Mutex<HashMap<Key, Arc<Connection>>>> = OnceLock::new();
    CONNECTIONS.get_or_init(Default::default)
}

pub(super) fn current(key: &Key) -> Option<Arc<Connection>> {
    connections()
        .lock()
        .ok()?
        .get(key)
        .filter(|c| c.live.load(Ordering::SeqCst))
        .cloned()
}

pub(super) fn close(key: &Key) {
    let removed = connections()
        .lock()
        .ok()
        .and_then(|mut all| all.remove(key));
    if let Some(connection) = removed {
        connection.fail();
    }
}

impl Connection {
    fn fail(&self) {
        self.live.store(false, Ordering::SeqCst);
        if let Ok(mut waiting) = self.waiting.lock() {
            for (_, sender) in waiting.drain() {
                let _ = sender.send(Err(LOST.into()));
            }
        }
    }
    fn write(&self, value: &Value) -> Result<()> {
        let text = value.to_string();
        if text.len() > MESSAGE {
            return Err("Browser request is too large".into());
        }
        let mut writer = self.writer.lock().map_err(|_| LOST)?;
        if text.len() < 256 * 1024 {
            return write_limited(&mut *writer, value, FRAME);
        }
        let chars: Vec<char> = text.chars().collect();
        let parts: Vec<String> = chars
            .chunks(PART)
            .map(|part| part.iter().collect())
            .collect();
        let id = random_string(16)?;
        for (index, data) in parts.iter().enumerate() {
            write_limited(
                &mut *writer,
                &json!({"type":"chunk","id":id,"index":index,"total":parts.len(),"data":data}),
                FRAME,
            )?;
        }
        Ok(())
    }
    pub(super) fn send(self: &Arc<Self>, mut request: Value) -> Result<Reply> {
        let id = random_string(16)?;
        let (sender, receiver) = mpsc::channel();
        self.waiting
            .lock()
            .map_err(|_| LOST)?
            .insert(id.clone(), sender);
        let reply = Reply {
            connection: self.clone(),
            id: id.clone(),
            receiver,
        };
        if !self.live.load(Ordering::SeqCst) {
            return Err(LOST.into());
        }
        request["type"] = json!("request");
        request["id"] = json!(id);
        request["deadlineMs"] = json!(super::now() * 1000 + 30_000);
        self.write(&request).map_err(|_| LOST)?;
        Ok(reply)
    }
    fn receive(&self, value: &Value) {
        let sender = value["id"]
            .as_str()
            .and_then(|id| self.waiting.lock().ok()?.remove(id));
        if let Some(sender) = sender {
            let _ = sender.send(match value["error"].as_str() {
                Some(error) => Err(error.to_owned()),
                None => Ok(value["value"].clone()),
            });
        }
    }
}

pub(super) struct Reply {
    connection: Arc<Connection>,
    id: String,
    receiver: mpsc::Receiver<Result<Value>>,
}
impl Reply {
    pub(super) fn wait(self) -> Result<Value> {
        self.receiver
            .recv_timeout(REPLY)
            .unwrap_or_else(|_| Err(LATE.into()))
    }
}
impl Drop for Reply {
    fn drop(&mut self) {
        if let Ok(mut waiting) = self.connection.waiting.lock() {
            waiting.remove(&self.id);
        }
    }
}

struct Parts {
    rows: Vec<Option<String>>,
    bytes: usize,
    started: Instant,
}
#[derive(Default)]
struct Assembler(HashMap<String, Parts>);
impl Assembler {
    fn accept(&mut self, value: Value) -> Result<Option<Value>> {
        if value["type"] != "chunk" {
            return Ok(Some(value));
        }
        self.0
            .retain(|_, parts| parts.started.elapsed() < Duration::from_secs(30));
        let id = value["id"].as_str().ok_or("Invalid chunk")?;
        let number = |key: &str| {
            value[key]
                .as_u64()
                .map(|n| n as usize)
                .ok_or("Invalid chunk")
        };
        let (index, total) = (number("index")?, number("total")?);
        let data = value["data"].as_str().ok_or("Invalid chunk")?;
        if total == 0 || total > 256 || index >= total || self.0.len() > 8 {
            return Err("Invalid chunk".into());
        }
        let parts = self.0.entry(id.to_owned()).or_insert_with(|| Parts {
            rows: vec![None; total],
            bytes: 0,
            started: Instant::now(),
        });
        parts.bytes += data.len();
        if parts.rows.len() != total || parts.rows[index].is_some() || parts.bytes > MESSAGE {
            return Err("Invalid chunk".into());
        }
        parts.rows[index] = Some(data.to_owned());
        if parts.rows.iter().any(Option::is_none) {
            return Ok(None);
        }
        let parts = self.0.remove(id).ok_or("Invalid chunk")?;
        let text: String = parts.rows.into_iter().flatten().collect();
        serde_json::from_str(&text).map(Some).map_err(message)
    }
}

pub(super) fn listen(key: Key, writer: open::Channel) -> Result<()> {
    let mut reader = writer
        .lock()
        .map_err(|_| LOST)?
        .try_clone()
        .map_err(message)?;
    reader.set_read_timeout(None).map_err(message)?;
    let connection = Arc::new(Connection {
        writer,
        waiting: Default::default(),
        live: AtomicBool::new(true),
    });
    close(&key);
    connections()
        .lock()
        .map_err(|_| LOST)?
        .insert(key.clone(), connection.clone());
    std::thread::spawn(move || {
        let mut assembler = Assembler::default();
        while let Ok(value) = read_limited(&mut reader, FRAME) {
            match assembler.accept(value) {
                Ok(Some(value)) if value["type"] == "result" => connection.receive(&value),
                Ok(_) => (),
                Err(_) => break,
            }
        }
        connection.fail();
        open::gone(&key, &connection.writer);
        let _ = reader.shutdown(std::net::Shutdown::Both);
        if let Ok(mut all) = connections().lock() {
            if all.get(&key).is_some_and(|c| Arc::ptr_eq(c, &connection)) {
                all.remove(&key);
            }
        }
    });
    Ok(())
}

pub(super) fn forward(mut input: impl Read + Send + 'static, stream: &UnixStream) -> Result<()> {
    let mut output = stream.try_clone().map_err(message)?;
    std::thread::spawn(move || {
        while let Ok(value) = read_limited(&mut input, FRAME) {
            if write_limited(&mut output, &value, FRAME).is_err() {
                break;
            }
        }
        let _ = output.shutdown(std::net::Shutdown::Both);
    });
    Ok(())
}

#[derive(Clone)]
pub struct Session {
    pub(super) key: Key,
    pub(super) sid: String,
    pub(super) title: String,
    profile: String,
}

pub fn session(
    root: &Path,
    organization: &str,
    profile: Option<&str>,
    group: (&str, &str),
    timeout: Duration,
) -> Result<Session> {
    session_with(
        root,
        organization,
        profile,
        group,
        timeout,
        open::wake_profile,
    )
}

pub fn session_with(
    root: &Path,
    organization: &str,
    profile: Option<&str>,
    (sid, title): (&str, &str),
    timeout: Duration,
    wake: impl FnOnce(&str, &str) -> Result<()>,
) -> Result<Session> {
    let (digest, selected) = links::destination(root, organization, profile)?;
    let key = (root.to_owned(), digest);
    let found = Session {
        key: key.clone(),
        sid: sid.into(),
        title: title.into(),
        profile: selected.clone(),
    };
    let mut wake = Some(wake);
    let deadline = Instant::now() + timeout;
    loop {
        if current(&key).is_some() {
            return Ok(found);
        }
        if open::listening(&key)? {
            return Err(OUTDATED.into());
        }
        if let Some(start) = wake.take() {
            start(&selected, &open::wake_mark(&key)?)?;
        }
        if Instant::now() >= deadline {
            return Err(
                "The Chrome extension is disconnected. Check the profile and extension connection."
                    .into(),
            );
        }
        std::thread::sleep(Duration::from_millis(100));
        if links::digest_of_chosen(root, organization, &selected)? != key.1 {
            return Err("Chrome pairing changed. Choose the profile again.".into());
        }
    }
}

impl Session {
    pub fn profile(&self) -> &str {
        &self.profile
    }
    pub(super) fn body(&self, kind: &str) -> Value {
        json!({"kind":kind,"sid":self.sid,"title":self.title})
    }
    pub fn request(&self, kind: &str) -> Result<Value> {
        current(&self.key)
            .ok_or(LOST)?
            .send(self.body(kind))?
            .wait()
    }
    pub fn endpoint(&self) -> Result<String> {
        super::relay::endpoint(self)
    }
}
