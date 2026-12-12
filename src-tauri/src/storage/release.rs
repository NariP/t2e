pub(super) fn secure_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or_default();
    !authority.is_empty()
        && !authority.contains(['@', '?', '#'])
        && !url.contains('\\')
        && !url.chars().any(|c| c.is_whitespace() || c.is_control())
}
