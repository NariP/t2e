use std::{env, path::Path, process::ExitCode};
fn execute() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    if !(5..=6).contains(&args.len()) {
        return Err("Usage: review-market preview|approve LOCAL_CHECKOUT HTTPS_REPOSITORY COMMIT OUTPUT_CATALOG [REVIEW_ID]".into());
    }
    let report = t2e::artifacts::market::review_file(
        &args[0],
        Path::new(&args[1]),
        &args[2],
        &args[3],
        Path::new(&args[4]),
        args.get(5).map(String::as_str),
    )?;
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
    );
    Ok(())
}
fn main() -> ExitCode {
    match execute() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
