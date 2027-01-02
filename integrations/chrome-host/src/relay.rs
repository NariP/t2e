use super::{
    control::{current, Connection, Key, Session},
    message, random_string, Result,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::ErrorKind,
    net::{TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tungstenite::{
    handshake::server::{ErrorResponse, Request, Response},
    Message,
};

const COMMAND: usize = 1_000_000;
const COMMANDS: usize = 64;
type Endpoints = HashMap<(Key, String), String>;

fn endpoints() -> Result<std::sync::MutexGuard<'static, Endpoints>> {
    static ENDPOINTS: OnceLock<Mutex<Endpoints>> = OnceLock::new();
    ENDPOINTS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "Browser channel unavailable".into())
}

pub(super) fn forget(key: &Key) {
    if let Ok(mut all) = endpoints() {
        all.retain(|(owner, _), _| owner != key);
    }
}

pub(super) fn endpoint(session: &Session) -> Result<String> {
    let id = (session.key.clone(), session.sid.clone());
    let mut all = endpoints()?;
    if let Some(url) = all.get(&id) {
        return Ok(url.clone());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(message)?;
    listener.set_nonblocking(true).map_err(message)?;
    let path = format!("/devtools/browser/{}", random_string(32)?);
    let port = listener.local_addr().map_err(message)?.port();
    let url = format!("ws://127.0.0.1:{port}{path}");
    all.insert(id.clone(), url.clone());
    drop(all);
    let session = session.clone();
    let address = url.clone();
    thread::spawn(move || {
        let busy = Arc::new(AtomicBool::new(false));
        while endpoints().is_ok_and(|all| all.get(&id) == Some(&address)) {
            match listener.accept() {
                Ok((stream, _)) => {
                    if busy.swap(true, Ordering::SeqCst) {
                        continue;
                    }
                    let (session, path, busy) = (session.clone(), path.clone(), busy.clone());
                    thread::spawn(move || {
                        let _ = serve(&session, stream, &path);
                        busy.store(false, Ordering::SeqCst);
                    });
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(30))
                }
                Err(_) => break,
            }
        }
    });
    Ok(url)
}

#[allow(clippy::result_large_err)]
fn admit(
    path: &str,
    request: &Request,
    response: Response,
) -> std::result::Result<Response, ErrorResponse> {
    let private = request.uri().path() == path
        && request.uri().query().is_none()
        && !request.headers().contains_key("origin");
    if private {
        return Ok(response);
    }
    let mut refused = ErrorResponse::new(Some("Private browser transport".into()));
    *refused.status_mut() = tungstenite::http::StatusCode::FORBIDDEN;
    Err(refused)
}

fn poll(
    session: Session,
    connection: Arc<Connection>,
    running: Arc<AtomicBool>,
    events: mpsc::Sender<Option<Value>>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        while running.load(Ordering::SeqCst) {
            let received = connection
                .send(session.body("events"))
                .and_then(|reply| reply.wait());
            let Ok(Value::Array(rows)) = received else {
                let _ = events.send(None);
                return;
            };
            for row in rows {
                if events.send(Some(row)).is_err() {
                    return;
                }
            }
        }
    })
}

fn answer(
    session: &Session,
    connection: &Arc<Connection>,
    command: &Value,
    output: mpsc::Sender<Option<Value>>,
) -> JoinHandle<()> {
    let mut reply = json!({"id":command["id"]});
    if let Some(id) = command.get("sessionId") {
        reply["sessionId"] = id.clone();
    }
    let mut body = session.body("command");
    body["command"] = command.clone();
    let sent = connection.send(body);
    thread::spawn(move || {
        match sent.and_then(|pending| pending.wait()) {
            Ok(value) => reply["result"] = value,
            Err(error) => reply["error"] = json!({"code":-32000,"message":error}),
        }
        let _ = output.send(Some(reply));
    })
}

fn same(session: &Session, connection: &Arc<Connection>) -> bool {
    current(&session.key).is_some_and(|now| Arc::ptr_eq(&now, connection))
}

fn serve(session: &Session, stream: TcpStream, path: &str) -> Result<()> {
    stream.set_nonblocking(false).map_err(message)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .map_err(message)?;
    let connection = current(&session.key).ok_or("Extension connection closed.")?;
    let mut socket = tungstenite::accept_hdr(stream, |request: &Request, response| {
        admit(path, request, response)
    })
    .map_err(message)?;
    socket.get_mut().set_nonblocking(true).map_err(message)?;
    let (output, outbox) = mpsc::channel();
    let running = Arc::new(AtomicBool::new(true));
    let events = poll(
        session.clone(),
        connection.clone(),
        running.clone(),
        output.clone(),
    );
    let mut commands: Vec<JoinHandle<()>> = Vec::new();
    let mut checked = Instant::now();
    'open: loop {
        if checked.elapsed() >= Duration::from_millis(100) {
            checked = Instant::now();
            if !same(session, &connection) {
                break;
            }
        }
        while let Ok(row) = outbox.try_recv() {
            let Some(value) = row else { break 'open };
            if deliver(&mut socket, value).is_err() {
                break 'open;
            }
        }
        match socket.read() {
            Ok(Message::Text(raw)) => {
                let Ok(command) = serde_json::from_str::<Value>(&raw) else {
                    break;
                };
                if !command["id"].is_number() || !command["method"].is_string() {
                    break;
                }
                if raw.len() > COMMAND {
                    let mut refused = json!({"id":command["id"],"error":{"code":-32000,"message":"Command exceeds the relay size limit"}});
                    if let Some(id) = command.get("sessionId") {
                        refused["sessionId"] = id.clone();
                    }
                    let _ = output.send(Some(refused));
                    continue;
                }
                commands.retain(|running| !running.is_finished());
                if commands.len() >= COMMANDS {
                    break;
                }
                commands.push(answer(session, &connection, &command, output.clone()));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => (),
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                thread::sleep(Duration::from_millis(2))
            }
            Err(_) => break,
        }
    }
    running.store(false, Ordering::SeqCst);
    let _ = socket.close(None);
    if same(session, &connection) {
        let _ = connection
            .send(session.body("dispose"))
            .and_then(|reply| reply.wait());
    }
    let _ = events.join();
    Ok(())
}

fn deliver(socket: &mut tungstenite::WebSocket<TcpStream>, value: Value) -> Result<()> {
    let mut sent = socket.send(Message::Text(value.to_string().into()));
    let deadline = Instant::now() + Duration::from_secs(10);
    while let Err(tungstenite::Error::Io(e)) = &sent {
        if e.kind() != ErrorKind::WouldBlock || Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(2));
        sent = socket.flush();
    }
    sent.map_err(message)
}
