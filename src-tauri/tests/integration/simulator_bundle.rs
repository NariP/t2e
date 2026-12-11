use serde_json::json;
use t2e::{artifacts, simulator};
#[test]
fn first_install_registers_one_simulator_without_installing_optional_player_or_starting_a_device() {
    let dir = tempfile::tempdir().unwrap();
    simulator::install(dir.path()).unwrap();
    simulator::install(dir.path()).unwrap();
    let value = artifacts::handle(dir.path(), json!({"op":"list","context":null})).unwrap();
    let rows = value.as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["bundle"]["manifest"]["name"], "Device simulator");
    assert_eq!(rows[0]["revision"], 1);
}
