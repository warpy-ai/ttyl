import Foundation

// The phone speaks the same languages as the Mac app (docs/I18N.md). English
// is the source text and the key; Localizable.xcstrings holds pt-BR, so a
// missing entry shows English. SwiftUI looks up plain literals such as
// `Text("Allow")` by itself; anything built at run time goes through `t`.
// Placeholders are `{name}`, as in the Mac app and the website.

/// `en` in the phone's language, with `{name}` placeholders filled.
func t(_ en: String, _ vars: [String: Any] = [:]) -> String {
    let s = Bundle.main.localizedString(forKey: en, value: en, table: nil)
    return vars.reduce(s) { $0.replacingOccurrences(of: "{\($1.key)}", with: "\($1.value)") }
}
