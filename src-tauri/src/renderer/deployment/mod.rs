mod cloud_builds;
mod cloud_releases;
mod cloud_services;
pub mod commands;
mod connectors;
mod deployments;
mod github_actions;
pub mod http;
mod local_data;
mod tickets;
mod vault;
pub use vault::use_wrapping_key;

pub(crate) fn has_add_on(root: &crate::profile::ProfileRoot) -> bool {
    vault::Vault::has_add_on(root)
}
