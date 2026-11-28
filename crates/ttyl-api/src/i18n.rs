//! The languages ttyl speaks (docs/I18N.md). English is the source text and
//! the key; other languages are tables keyed by it, so a missing entry falls
//! back to English instead of failing.
//!
//! One process-wide language: ttyld learns it from the app (`PUT
//! /v1/locale`), the app from the owner's choice or macOS.

use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Locale {
    #[default]
    En,
    PtBr,
}

/// Every language, in the order a picker lists them.
pub const LOCALES: [Locale; 2] = [Locale::En, Locale::PtBr];

impl Locale {
    /// The BCP 47 tag: `en`, `pt-BR`.
    pub fn tag(self) -> &'static str {
        match self {
            Locale::En => "en",
            Locale::PtBr => "pt-BR",
        }
    }

    /// The closest language ttyl speaks to a tag such as `pt_BR`,
    /// `pt-PT`, `en-GB` or `fr`. Any Portuguese gets pt-BR; anything ttyl
    /// doesn't speak gets English.
    pub fn from_tag(tag: &str) -> Locale {
        let t = tag.trim().to_ascii_lowercase();
        if t == "pt" || t.starts_with("pt-") || t.starts_with("pt_") {
            Locale::PtBr
        } else {
            Locale::En
        }
    }

    /// The same, but `None` for anything that isn't a language ttyl speaks.
    pub fn parse(tag: &str) -> Option<Locale> {
        let t = tag.trim().to_ascii_lowercase();
        match t.as_str() {
            "en" => Some(Locale::En),
            _ if t.starts_with("en-") || t.starts_with("en_") => Some(Locale::En),
            "pt" => Some(Locale::PtBr),
            _ if t.starts_with("pt-") || t.starts_with("pt_") => Some(Locale::PtBr),
            _ => None,
        }
    }

    /// The language's name in itself, for a picker.
    pub fn native_name(self) -> &'static str {
        match self {
            Locale::En => "English",
            Locale::PtBr => "Português (Brasil)",
        }
    }
}

static CURRENT: AtomicU8 = AtomicU8::new(0);

pub fn set_locale(l: Locale) {
    CURRENT.store(l as u8, Ordering::SeqCst);
}

pub fn locale() -> Locale {
    match CURRENT.load(Ordering::SeqCst) {
        1 => Locale::PtBr,
        _ => Locale::En,
    }
}

/// `en` in the current language.
pub fn tr(en: &'static str) -> &'static str {
    tr_in(locale(), en)
}

/// `en` in `l`; English when the table has no entry.
pub fn tr_in(l: Locale, en: &'static str) -> &'static str {
    match l {
        Locale::En => en,
        Locale::PtBr => PT_BR
            .iter()
            .find(|(k, _)| *k == en)
            .map(|(_, v)| *v)
            .unwrap_or(en),
    }
}

/// `en` in the current language with `{name}` placeholders filled in.
pub fn trf(en: &'static str, args: &[(&str, &str)]) -> String {
    fill(tr(en), args)
}

/// Fills `{name}` placeholders.
pub fn fill(template: &str, args: &[(&str, &str)]) -> String {
    let mut out = template.to_owned();
    for (k, v) in args {
        out = out.replace(&format!("{{{k}}}"), v);
    }
    out
}

/// Brazilian Portuguese. Keep it in the voice and glossary of docs/I18N.md.
const PT_BR: &[(&str, &str)] = &[
    // ---- ttyld notifications (crates/ttyld/src/alerts.rs)
    ("A mate", "Um parça"),
    ("{name} is back from later", "{name} voltou do depois"),
    ("You put this off until now.", "Você deixou isso pra agora."),
    ("{name} hit a problem", "{name} deu de cara com um problema"),
    (
        "Open its box to see what failed.",
        "Abra a janela dele pra ver o que falhou.",
    ),
    ("{name} has a question", "{name} tem uma pergunta"),
    (
        "Open its box to answer.",
        "Abra a janela dele pra responder.",
    ),
    ("{name} needs a yes", "{name} precisa de um sim"),
    (
        "{name} asks you to merge {pr}",
        "{name} pede pra você fazer merge de {pr}",
    ),
    (
        "Routine for {name} didn't run",
        "A rotina de {name} não rodou",
    ),
    ("{name} is connected", "{name} está conectado"),
    (
        "{name} needs you to sign in again",
        "{name} precisa que você entre de novo",
    ),
    ("{name} didn't connect", "{name} não conectou"),
    (
        "Mates in {profile} can use it from now on.",
        "Os parças em {profile} já podem usar.",
    ),
    ("{name} is ready", "{name} terminou"),
    (
        "{replied} replied, {passed} passed",
        "{replied} responderam, {passed} passaram",
    ),
    ("{replied} mates replied", "{replied} parças responderam"),
    ("1 mate replied", "1 parça respondeu"),
    (
        "An approval is still waiting in its box.",
        "Tem uma aprovação esperando na janela dele.",
    ),
    (
        "Still waiting on your answer.",
        "Ainda esperando sua resposta.",
    ),
    ("{name} is still waiting", "{name} ainda está esperando"),
    // ---- menu bar menu (app/src-tauri/src/lib.rs)
    (
        "{name} needs a yes: {tool}",
        "{name} precisa de um sim: {tool}",
    ),
    ("New mate", "Novo parça"),
    ("Show input bar", "Mostrar a barra"),
    ("Open ttyl window", "Abrir a janela do ttyl"),
    ("Take a snapshot (both ⇧)", "Tirar uma captura (os dois ⇧)"),
    ("Arrange boxes", "Organizar janelas"),
    ("Keep mates on top", "Manter parças na frente"),
    ("Workspaces…", "Workspaces…"),
    ("Team stand-up", "Daily do time"),
    ("Skills…", "Skills…"),
    ("Routines…", "Rotinas…"),
    ("Profiles…", "Perfis…"),
    ("Apps…", "Apps…"),
    ("Phone…", "Celular…"),
    ("Reopen", "Reabrir"),
    ("unnamed", "sem nome"),
    ("Voice: Off", "Voz: desligada"),
    ("Voice: Push to talk", "Voz: segurar para falar"),
    ("Voice: Open mic", "Voz: microfone aberto"),
    ("Off", "Desligado"),
    (
        "Push to talk (hold ⌃⌥Space)",
        "Segurar para falar (segure ⌃⌥Espaço)",
    ),
    ("Open mic", "Microfone aberto"),
    ("Speak replies", "Ler respostas em voz alta"),
    ("When I talk", "Quando eu falar"),
    (
        "Short version of every reply",
        "Versão curta de toda resposta",
    ),
    ("Every reply in full", "Toda resposta inteira"),
    ("Stop speaking", "Parar de falar"),
    ("Voices and notifications…", "Vozes e notificações…"),
    ("Language", "Idioma"),
    ("System", "Sistema"),
    ("Setup…", "Configuração…"),
    ("About ttyl", "Sobre o ttyl"),
    ("Quit ttyl", "Sair do ttyl"),
    // ---- windows, dialogs and test notifications (app/src-tauri)
    ("ttyl settings", "Ajustes do ttyl"),
    ("Set up ttyl", "Configurar o ttyl"),
    ("Choose a folder", "Escolha uma pasta"),
    ("Choose a file", "Escolha um arquivo"),
    (
        "notifications are off in ttyl",
        "as notificações estão desligadas no ttyl",
    ),
    (
        "This is how a mate taps you on the shoulder.",
        "É assim que um parça te cutuca.",
    ),
    (
        "This is how your mates will reach you.",
        "É assim que seus parças vão falar com você.",
    ),
];

#[cfg(test)]
mod tests {
    use super::*;

    fn holes(s: &str) -> Vec<String> {
        let mut v: Vec<String> = s
            .split('{')
            .skip(1)
            .filter_map(|p| p.split_once('}').map(|(k, _)| k.to_owned()))
            .collect();
        v.sort();
        v
    }

    #[test]
    fn tags() {
        assert_eq!(Locale::from_tag("pt_BR"), Locale::PtBr);
        assert_eq!(Locale::from_tag("pt-PT"), Locale::PtBr);
        assert_eq!(Locale::from_tag("en-GB"), Locale::En);
        assert_eq!(Locale::from_tag("fr"), Locale::En);
        assert_eq!(Locale::parse("fr"), None);
        assert_eq!(Locale::parse("pt-BR"), Some(Locale::PtBr));
        for l in LOCALES {
            assert_eq!(Locale::parse(l.tag()), Some(l));
        }
    }

    #[test]
    fn falls_back_to_english() {
        assert_eq!(tr_in(Locale::PtBr, "no such string"), "no such string");
        assert_eq!(tr_in(Locale::PtBr, "New mate"), "Novo parça");
        assert_eq!(tr_in(Locale::En, "New mate"), "New mate");
    }

    #[test]
    fn placeholders_match_and_keys_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for (en, pt) in PT_BR {
            assert!(seen.insert(*en), "duplicate key {en:?}");
            assert_eq!(holes(en), holes(pt), "placeholders differ in {en:?}");
            assert!(!pt.trim().is_empty(), "empty translation for {en:?}");
        }
    }

    #[test]
    fn fills() {
        assert_eq!(fill("{a} and {b}", &[("a", "1"), ("b", "2")]), "1 and 2");
    }
}
