//! The emoji a mate may put in its dock badge (`set_status` `emoji`).
//!
//! Exactly one emoji, so the badge can't carry text: a pictograph with its
//! optional variation selector, skin tone and ZWJ joins (👩🏽‍💻), a flag made
//! of two regional indicators (🇧🇷), a tag-sequence flag, or a keycap (3️⃣).
//! Anything else is dropped rather than shown.

/// The longest emoji we accept, in chars. Real ZWJ families stay well under.
const MAX_CHARS: usize = 16;

const ZWJ: char = '\u{200D}';
const VS16: char = '\u{FE0F}';
const KEYCAP: char = '\u{20E3}';

fn is_pictograph(c: char) -> bool {
    matches!(c as u32,
        0x00A9 | 0x00AE | 0x203C | 0x2049 | 0x2122 | 0x2139
        | 0x2194..=0x21AA
        | 0x231A..=0x23FF
        | 0x24C2
        | 0x25AA..=0x25FE
        | 0x2600..=0x27BF
        | 0x2934 | 0x2935
        | 0x2B05..=0x2B55
        | 0x3030 | 0x303D | 0x3297 | 0x3299
        | 0x1F000..=0x1F0FF
        | 0x1F100..=0x1F1E5
        | 0x1F200..=0x1F2FF
        | 0x1F300..=0x1F5FF
        | 0x1F600..=0x1F64F
        | 0x1F680..=0x1F6FF
        | 0x1F700..=0x1F7FF
        | 0x1F800..=0x1F8FF
        | 0x1F900..=0x1F9FF
        | 0x1FA00..=0x1FAFF)
}

fn is_regional(c: char) -> bool {
    matches!(c as u32, 0x1F1E6..=0x1F1FF)
}

fn is_skin_tone(c: char) -> bool {
    matches!(c as u32, 0x1F3FB..=0x1F3FF)
}

fn is_tag(c: char) -> bool {
    matches!(c as u32, 0xE0020..=0xE007F)
}

/// Returns the emoji, trimmed, when `s` is exactly one emoji; `None`
/// otherwise (empty, text, two emoji, stray joiners).
pub fn sanitize_emoji(s: &str) -> Option<String> {
    let s = s.trim();
    let chars: Vec<char> = s.chars().collect();
    if chars.is_empty() || chars.len() > MAX_CHARS {
        return None;
    }

    // Flags: two regional indicators and nothing else.
    if chars.iter().any(|&c| is_regional(c)) {
        return (chars.len() == 2 && chars.iter().all(|&c| is_regional(c))).then(|| s.to_owned());
    }

    // Keycaps: 0-9, # or *, an optional VS16, then U+20E3.
    if chars.contains(&KEYCAP) {
        let base_ok = matches!(chars[0], '0'..='9' | '#' | '*');
        let tail_ok = matches!(&chars[1..], [KEYCAP] | [VS16, KEYCAP]);
        return (base_ok && tail_ok).then(|| s.to_owned());
    }

    // One or more pictographs joined by ZWJ, each with optional VS16, skin
    // tone, or (for the first) a tag sequence ending in U+E007F.
    let mut expect_base = true;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if expect_base {
            if !is_pictograph(c) {
                return None;
            }
            expect_base = false;
        } else if c == ZWJ {
            expect_base = true;
        } else if c == VS16 || is_skin_tone(c) {
            // modifies the pictograph before it
        } else if is_tag(c) {
            // a tag sequence must close with CANCEL TAG and end the emoji
            while i < chars.len() && is_tag(chars[i]) {
                i += 1;
            }
            return (i == chars.len() && chars[i - 1] == '\u{E007F}').then(|| s.to_owned());
        } else if is_pictograph(c) {
            // a second emoji without a joiner
            return None;
        } else {
            return None;
        }
        i += 1;
    }
    (!expect_base).then(|| s.to_owned())
}

#[cfg(test)]
mod tests {
    use super::sanitize_emoji;

    #[test]
    fn accepts_single_emoji() {
        for e in [
            "🎉",
            "🔥",
            "☕",
            "☕️",
            "❤️",
            "👍🏽",
            "👩🏽‍💻",
            "👨‍👩‍👧‍👦",
            "🇧🇷",
            "3️⃣",
            "#⃣",
            "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
            " 🧪 ",
        ] {
            assert_eq!(sanitize_emoji(e).as_deref(), Some(e.trim()), "{e:?}");
        }
    }

    #[test]
    fn rejects_everything_else() {
        for e in [
            "",
            " ",
            "?",
            "!",
            "a",
            "ok",
            "🎉🎉",
            "🎉 ok",
            "ok 🎉",
            "🇧",
            "🇧🇷🇵🇹",
            "\u{200D}",
            "🎉\u{200D}",
            "\u{FE0F}",
            "33️⃣",
            "x\u{20E3}",
            "<b>",
            "🏴\u{E0067}",
        ] {
            assert_eq!(sanitize_emoji(e), None, "{e:?}");
        }
    }
}
