use semver::Version;
use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Release {
    pub product: String,
    pub version: String,
    pub url: String,
    pub sha256: String,
}
impl Release {
    pub fn newer_than(&self, current: &str) -> Result<bool, String> {
        if self.product != "t2e"
            || !secure_url(&self.url)
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err("Invalid update manifest".into());
        }
        let parse = |v: &str| Version::parse(v).map_err(|e| e.to_string());
        Ok(parse(&self.version)?
            .cmp_precedence(&parse(current)?)
            .is_gt())
    }
}
pub fn secure_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or_default();
    !authority.is_empty()
        && !authority.contains(['@', '?', '#'])
        && !url.contains('\\')
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub trait Delivery {
    type Package;
    fn verified_manifest(&mut self) -> Result<Release, String>;
    fn verify_package(&mut self, offer: &Release) -> Result<Self::Package, String>;
    fn start(&mut self, package: Self::Package) -> Result<(), String>;
}
pub fn available(feed: &mut impl Delivery, current: &str) -> Result<Option<String>, String> {
    let release = feed.verified_manifest()?;
    Ok(release.newer_than(current)?.then_some(release.version))
}
pub fn install(feed: &mut impl Delivery, current: &str, expected: &str) -> Result<(), String> {
    let release = feed.verified_manifest()?;
    if release.version != expected || !release.newer_than(current)? {
        return Err("The available version changed. Check again.".into());
    }
    let pkg = feed.verify_package(&release)?;
    feed.start(pkg)
}
