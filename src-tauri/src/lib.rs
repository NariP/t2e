pub mod agent_desktop;
pub mod app_menu;
pub mod artifacts;
pub mod browser;
pub mod changes;
pub mod chrome;
pub mod clock;
pub mod dev;
pub mod flows;
mod git_pool;
pub mod heavy_gate;
pub mod jobs;
pub mod native_controls;
pub mod onboarding;
pub mod organizations;
pub mod p2_commands;
mod process_guard;
pub mod profile;
pub mod remote;
mod runner_rpc;
mod runners;
pub mod skill_improvement;
#[path = "storage/open.rs"]
mod sqlite;
#[cfg(test)]
mod sqlite_trace;
pub mod storage;
pub mod tickets;
pub mod workspace;

pub mod inbox;

pub mod routines;
pub mod speech_input;

pub mod today;

pub mod upgrade_notice;
pub mod usage;

pub mod command_bar;
pub mod desktop_pet;

pub mod external_logs;
pub mod simulator;
pub mod weather_location;

pub mod renderer;

#[cfg(test)]
mod ipc_types;

// Preserve an explicit JSON null while still allowing an absent member.
fn present_wire_value<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<serde_json::Value>, D::Error> {
    serde::Deserialize::deserialize(value).map(Some)
}

pub(crate) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub(crate) fn sha256_hex(data: impl AsRef<[u8]>) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(data))
}

#[cfg(test)]
mod test_support;

#[cfg(test)]
mod helper_tests {
    #[test]
    fn shared_helpers_keep_their_output() {
        assert_eq!(
            super::sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            super::err(std::fmt::Error),
            "an error occurred when formatting an argument"
        );
    }
}

#[cfg(test)]
mod ipc_contract_tests;
