//! Small shared helpers for the worker.

/// Deterministic, URL-safe id for idempotent upserts (FNV-1a 64-bit hash).
pub fn stable_id(prefix: &str, key: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{prefix}-{hash:016x}")
}

/// Read an env var, treating missing or empty values as unset.
pub fn env_or(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// Collapse all runs of whitespace into single spaces and trim.
pub fn collapse_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Truncate to at most `max` characters (on a char boundary), appending an ellipsis.
pub fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// Escape text for interpolation into Typst *markup* (inside `[...]` content).
pub fn typst_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' | '#' | '*' | '_' | '`' | '$' | '<' | '>' | '@' | '[' | ']' | '~' | '^' | '='
            | '+' | '-' | '/' | '"' | '\'' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Quote a string as a Typst string literal.
#[cfg(test)]
pub fn typst_str(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => {}
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push(' '),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_id_is_deterministic_and_distinct() {
        assert_eq!(stable_id("opp", "hello"), stable_id("opp", "hello"));
        assert_ne!(stable_id("opp", "hello"), stable_id("opp", "world"));
        assert_ne!(stable_id("a", "hello"), stable_id("b", "hello"));
        assert!(stable_id("opp", "hello").starts_with("opp-"));
        assert_eq!(stable_id("opp", "hello").len(), 4 + 16);
    }

    #[test]
    fn truncate_chars_respects_boundaries() {
        assert_eq!(truncate_chars("hello", 10), "hello");
        assert_eq!(truncate_chars("hello", 5), "hello");
        assert_eq!(truncate_chars("hello world", 8).chars().count(), 8);
        assert!(truncate_chars("héllo wörld", 6).starts_with("héllo"));
    }

    #[test]
    fn collapse_whitespace_tidies_text() {
        assert_eq!(collapse_whitespace("  a\n b\t c  "), "a b c");
        assert_eq!(collapse_whitespace("   "), "");
    }

    #[test]
    fn typst_escape_and_str_escape_specials() {
        assert_eq!(typst_escape("a#b*c"), "a\\#b\\*c");
        assert_eq!(typst_str("say \"hi\"\n"), "\"say \\\"hi\\\"\\n\"");
    }
}
