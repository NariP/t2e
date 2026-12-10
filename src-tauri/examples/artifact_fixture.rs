use std::{io, path::PathBuf};

fn main() {
    let root = PathBuf::from(std::env::args_os().nth(1).expect("temporary profile path"));
    let request = serde_json::from_reader(io::stdin()).expect("JSON request");
    let result = match t2e::artifacts::handle(&root, request) {
        Ok(value) => serde_json::json!({ "ok": value }),
        Err(error) => serde_json::json!({ "error": error }),
    };
    serde_json::to_writer(io::stdout(), &result).expect("write fixture response");
}
