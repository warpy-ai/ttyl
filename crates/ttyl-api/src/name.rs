//! Mate names: 1 to 16 characters, starting with a letter, then letters,
//! digits or dashes. Unique among open mates ignoring case (enforced by
//! `ttyld`). Some words are reserved because the input bar gives them a
//! meaning.

use thiserror::Error;

pub const RESERVED_NAMES: &[&str] = &[
    "all", "new", "everyone", "mate", "ttyl", "mates", "call", "unhinged",
];
pub const MAX_NAME_LEN: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum NameError {
    #[error("a name needs 1 to 16 characters")]
    Length,
    #[error("a name must start with a letter")]
    FirstChar,
    #[error("a name can only use letters, digits and dashes")]
    Chars,
    #[error("`{0}` is reserved")]
    Reserved(String),
}

/// Checks a proposed name and returns it lowercased, which is how names are
/// stored and compared.
pub fn validate_name(raw: &str) -> Result<String, NameError> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_LEN {
        return Err(NameError::Length);
    }
    let mut chars = name.chars();
    if !chars.next().is_some_and(|c| c.is_ascii_alphabetic()) {
        return Err(NameError::FirstChar);
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(NameError::Chars);
    }
    let lower = name.to_ascii_lowercase();
    if RESERVED_NAMES.contains(&lower.as_str()) {
        return Err(NameError::Reserved(lower));
    }
    Ok(lower)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_and_lowercases() {
        assert_eq!(validate_name("Research").unwrap(), "research");
        assert_eq!(validate_name("pr-bot2").unwrap(), "pr-bot2");
        assert_eq!(validate_name("a").unwrap(), "a");
        assert_eq!(validate_name("abcdefghijklmnop").unwrap().len(), 16);
    }

    #[test]
    fn rejects_bad_names() {
        assert_eq!(validate_name(""), Err(NameError::Length));
        assert_eq!(validate_name("abcdefghijklmnopq"), Err(NameError::Length));
        assert_eq!(validate_name("3d"), Err(NameError::FirstChar));
        assert_eq!(validate_name("-x"), Err(NameError::FirstChar));
        assert_eq!(validate_name("pr bot"), Err(NameError::Chars));
        assert_eq!(validate_name("pr_bot"), Err(NameError::Chars));
        assert_eq!(validate_name("café"), Err(NameError::Chars));
        assert_eq!(validate_name("ALL"), Err(NameError::Reserved("all".into())));
        assert!(validate_name("everyone").is_err());
        assert!(validate_name("mate").is_err());
        assert!(validate_name("new").is_err());
        assert_eq!(
            validate_name("Call"),
            Err(NameError::Reserved("call".into()))
        );
        assert!(validate_name("unhinged").is_err());
    }
}
