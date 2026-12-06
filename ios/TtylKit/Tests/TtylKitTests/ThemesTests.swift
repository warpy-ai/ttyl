import XCTest
@testable import TtylKit

// The same palettes and values as app/src/lib/theme.test.ts, so the phone
// and the Mac mix the same colours; then the phone's own tokens.

private func c(_ s: String) -> RGBA { RGBA(css: s)! }

private let ink = Palette(bg: c("#000000"), fg: c("#ffffff"), accent: c("#ff0000"))
private let paper = Palette(bg: c("#f0f0f0"), fg: c("#000000"), accent: c("#0000ff"))

/// app/src/lib/themes.json, as the app bundles it.
private let table: ThemeTable = {
    let file = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("app/src/lib/themes.json")
    return try! ThemeTable(json: Data(contentsOf: file))
}()

private func expect<K>(_ got: TokenColors<K>, _ want: [K: String], _ why: String = "", line: UInt = #line) {
    for (k, v) in want { XCTAssertEqual(got[k], c(v), "\(why) \(k)", line: line) }
}

final class ThemeTokensTests: XCTestCase {
    func testSurfacesAreTheTextColourMixedIntoTheBackgroundByTheRatioTable() {
        expect(tokens(ink, .dark), [
            .windowBg: "#000000", .text: "#ffffff",
            .solid: "#050505", .sidebar: "#0a0a0a", .card: "#0d0d0d", .raised: "#161616",
            .faint: "#7a7a7a", .textDim: "#a1a1a1",
            .glass: "rgba(5, 5, 5, 0.9)",
            .edge: "rgba(255, 255, 255, 0.11)", .edgeStrong: "rgba(255, 255, 255, 0.2)",
            .fill: "rgba(255, 255, 255, 0.085)", .fillSoft: "rgba(255, 255, 255, 0.048)",
        ])
    }

    func testInLightCardsAreWhiteAndEdgesALittleStronger() {
        expect(tokens(paper, .light), [
            .solid: "#ebebeb", .card: "#ffffff",
            .edge: "rgba(0, 0, 0, 0.12)", .edgeStrong: "rgba(0, 0, 0, 0.22)",
        ])
    }

    func testDimTextTakesMoreOfTheTextColourUntilItReads4_5To1OnThePane() {
        // Ember's light scheme: 63% comes out near 3.6:1.
        let pale = Palette(bg: c("#faf4ee"), fg: c("#3f3027"), accent: c("#c8622f"))
        let v = tokens(pale, .light)
        let ratio = contrast(v[.textDim], v[.solid])
        XCTAssertGreaterThanOrEqual(ratio, 4.5)
        XCTAssertLessThan(ratio, 4.7)
    }

    func testTheAccentComesFromTheThemeUnlessTheAppearancePicksOne() {
        XCTAssertEqual(tokens(ink, .dark)[.accent], c("#ff0000"))
        expect(tokens(ink, .dark, accent: c("#00ff00")), [
            .accent: "#00ff00", .accentSoft: "rgba(0, 255, 0, 0.092)", .accentRing: "rgba(0, 255, 0, 0.127)",
        ])
    }

    func testTheLabelOnAnAccentIsWhiteOnADarkOneTheBackgroundOrNearBlackOnALightOne() {
        XCTAssertEqual(tokens(ink, .dark, accent: c("#3d6ef5"))[.onAccent], c("#ffffff"))
        XCTAssertEqual(tokens(ink, .dark, accent: c("#f2f2f2"))[.onAccent], c("#000000"))
        XCTAssertEqual(tokens(paper, .light, accent: c("#f2c94c"))[.onAccent], c("#111111"))
    }

    func testARunningRingIsInkWhateverTheAccent() {
        XCTAssertEqual(tokens(ink, .dark, accent: c("#3d6ef5"))[.ring], c("rgba(255, 255, 255, 0.8)"))
    }

    func testATunedTokenWinsOverTheMixAndATunedPaneCarriesItsGlass() {
        var p = ink
        p.tuned = [.solid: c("#202020"), .textDim: c("#999999")]
        expect(tokens(p, .dark), [
            .solid: "#202020", .glass: "rgba(32, 32, 32, 0.9)", .glassIdle: "rgba(32, 32, 32, 0.84)", .textDim: "#999999",
        ])
    }
}

final class ThemeTableTests: XCTestCase {
    // app/src/styles.css before the engine: Warm ink must paint exactly these on the Mac.
    private let warmInkMac: [Scheme: [Token: String]] = [
        .dark: [
            .windowBg: "#16110f", .solid: "#221a17", .glass: "rgba(34, 26, 23, 0.9)", .glassIdle: "rgba(34, 26, 23, 0.84)",
            .card: "#2a211d", .text: "#efe6df", .textDim: "#a8988d", .edge: "rgba(255, 220, 200, 0.09)",
            .fill: "rgba(255, 235, 220, 0.08)", .fillSoft: "rgba(255, 235, 220, 0.06)", .ring: "rgba(255, 240, 230, 0.8)",
            .accent: "#efe6df", .onAccent: "rgba(34, 26, 23, 0.9)",
        ],
        .light: [
            .windowBg: "#ebe6e1", .solid: "#fcfaf8", .glass: "rgba(252, 250, 248, 0.9)", .glassIdle: "rgba(252, 250, 248, 0.84)",
            .card: "#ffffff", .text: "#1c1714", .textDim: "#62574f", .edge: "rgba(40, 20, 10, 0.08)",
            .fill: "rgba(40, 20, 10, 0.08)", .fillSoft: "rgba(40, 20, 10, 0.06)", .ring: "rgba(28, 23, 20, 0.8)",
            .accent: "#1c1714", .onAccent: "rgba(252, 250, 248, 0.9)",
        ],
    ]

    // ios/App/Theme.swift before the engine: Warm ink must paint exactly these
    // on the phone, but for running, which is ink now, as on the Mac.
    private let warmInkPhone: [Scheme: [PhoneToken: String]] = [
        .dark: [
            .bg: "#16110f", .surface: "#221a17", .raised: "#2e2522", .deep: "#0f0b0a", .text: "#efe6df",
            .dim: "#a8988d", .faint: "#948379", .edge: "rgba(255, 219.3, 198.9, 0.09)", .held: "#5a4e48",
            .running: "rgba(255, 240, 230, 0.8)", .accent: "#efe6df", .onAccent: "#16110f",
        ],
        .light: [
            .bg: "#f2eeea", .surface: "#fcfaf8", .raised: "#e9e3dd", .deep: "#ede7e1", .text: "#1c1714",
            .dim: "#62574f", .faint: "#786c63", .edge: "rgba(40.8, 20.4, 10.2, 0.09)", .held: "#b5aaa1",
            .running: "rgba(28, 23, 20, 0.8)", .accent: "#1c1714", .onAccent: "#f2eeea",
        ],
    ]

    func testWarmInkComesFirstAsDefaultAndIdsAreUnique() {
        XCTAssertEqual(table.themes.first?.id, "default")
        XCTAssertEqual(Set(table.themes.map(\.id)).count, table.themes.count)
        XCTAssertEqual(table.theme("sepia").id, "default")
        XCTAssertEqual(table.theme("pine").name, "Pine")
    }

    func testWarmInkHasBothSchemesSoItFollowsTheSystem() {
        XCTAssertNil(table.theme("default").only)
    }

    func testWarmInkPaintsTheMacsLookBeforeThemes() {
        for scheme in [Scheme.dark, .light] {
            expect(tokens(table.theme("default").shown(scheme).palette, scheme), warmInkMac[scheme]!, scheme.rawValue)
        }
    }

    func testWarmInkLabelsAPickedAccentByItsOwnLightnessNotTheTunedLabel() {
        let warm = table.theme("default")
        XCTAssertEqual(tokens(warm.dark!, .dark, accent: c("#3d6ef5"))[.onAccent], c("#ffffff"))
        XCTAssertEqual(tokens(warm.light!, .light, accent: c("#e8963a"))[.onAccent], c("#111111"))
        XCTAssertEqual(phoneTokens(warm.dark!, .dark, accent: c("#3d6ef5"))[.onAccent], c("#ffffff"))
        XCTAssertEqual(phoneTokens(warm.light!, .light, accent: c("#e8963a"))[.onAccent], c("#111111"))
    }

    func testWarmInkPaintsThePhonesLookBeforeThemesInEveryToken() {
        for scheme in [Scheme.dark, .light] {
            let want = warmInkPhone[scheme]!
            XCTAssertEqual(Set(want.keys), Set(PhoneToken.allCases))
            expect(phoneTokens(table.theme("default").shown(scheme).palette, scheme), want, scheme.rawValue)
        }
    }

    func testDimTextReads4_5To1OnThePaneInEveryThemeAndScheme() {
        for t in table.themes {
            for (scheme, p) in [t.shown(.dark), t.shown(.light)] {
                let v = tokens(p, scheme)
                XCTAssertGreaterThanOrEqual(contrast(v[.textDim], v[.solid]), 4.5, "\(t.id) \(scheme)")
            }
        }
    }

    func testAThemeWithOneSchemePaintsItWhateverSchemeIsAsked() throws {
        let palette: [String: Any] = ["bg": "#000000", "fg": "#ffffff", "accent": "#ff0000"]
        let json = try JSONSerialization.data(withJSONObject: ["themes": [
            ["id": "night", "name": "Night", "dark": palette],
            ["id": "day", "name": "Day", "light": palette],
        ], "accents": [String]()])
        let t = try ThemeTable(json: json)
        XCTAssertEqual([t.theme("night").only, t.theme("day").only], [.dark, .light])
        for asked in [Scheme.dark, .light] {
            XCTAssertEqual(t.theme("night").shown(asked).scheme, .dark)
            XCTAssertEqual(t.theme("day").shown(asked).scheme, .light)
        }
        XCTAssertEqual(table.theme("sky").shown(.dark).scheme, .light)
        XCTAssertEqual(table.theme("default").shown(.dark).scheme, .dark)
    }

    func testAThemeWithNeitherSchemeIsRefused() throws {
        let json = try JSONSerialization.data(withJSONObject: ["themes": [["id": "x", "name": "X"]], "accents": [String]()])
        XCTAssertThrowsError(try ThemeTable(json: json))
    }

    func testAccentSwatchesAreTheSixFromDesignAndNoneIsRed() {
        XCTAssertEqual(table.accents.count, 6)
        XCTAssertFalse(table.accents.contains(c("#f25c5c")))
    }

    func testAnUnknownTokenOrColourIsRefused() throws {
        let theme = { (phone: [String: String]) in
            let palette: [String: Any] = ["bg": "#000000", "fg": "#ffffff", "accent": "#ff0000", "phone": phone]
            let t: [String: Any] = ["id": "x", "name": "X", "light": palette, "dark": palette]
            return try JSONSerialization.data(withJSONObject: ["themes": [t], "accents": [String]()])
        }
        XCTAssertNoThrow(try ThemeTable(json: theme(["surface": "#111111"])))
        XCTAssertThrowsError(try ThemeTable(json: theme(["surfce": "#111111"])))
        XCTAssertThrowsError(try ThemeTable(json: theme(["surface": "blue"])))
    }

    func testTheMacsImportedThemesJoinAfterTheBuiltInOnes() {
        let dark = ThemeEntry.Colors(bg: "#101010", fg: "#f0f0f0", accent: "#3d6ef5")
        let t = table.with([
            ThemeEntry(id: "mine", name: "Mine", dark: dark),
            ThemeEntry(id: "graphite", name: "Not graphite", light: dark),
            ThemeEntry(id: "broken", name: "Broken", dark: .init(bg: "black", fg: "#f0f0f0", accent: "#3d6ef5")),
            ThemeEntry(id: "empty", name: "Empty"),
        ])
        XCTAssertEqual(t.themes.map(\.id), table.themes.map(\.id) + ["mine"])
        XCTAssertEqual(t.theme("mine").shown(.light).scheme, .dark)
        XCTAssertEqual(t.theme("mine").dark?.accent, c("#3d6ef5"))
        XCTAssertEqual(t.theme("graphite").name, table.theme("graphite").name)
    }
}

final class PhoneTokensTests: XCTestCase {
    func testThePhoneMixesFromTheSameThreeColours() {
        // Cards are the Mac's card: 5% in dark, white in light.
        expect(phoneTokens(table.theme("ttyl-dark").dark!, .dark), [
            .bg: "#121316", .surface: "#1d1e21", .raised: "#252528", .text: "#ececee",
            .edge: "rgba(236, 236, 238, 0.11)", .accent: "#6cb4ff", .onAccent: "#121316",
        ])
        expect(phoneTokens(table.theme("ttyl-light").light!, .light), [.bg: "#f1f1f3", .surface: "#ffffff", .accent: "#1f6fd1"])
    }

    func testARunningMateIsTheMacsInkRingInEveryThemeWhateverTheAccent() {
        for t in table.themes {
            for (scheme, p) in [t.shown(.dark), t.shown(.light)] {
                let running = phoneTokens(p, scheme, accent: c("#3d6ef5"))[.running]
                XCTAssertEqual(running, tokens(p, scheme)[.ring], "\(t.id) \(scheme)")
                XCTAssertEqual(running.a, 0.8)
            }
        }
    }

    func testCodeSinksBelowTheWindowInDarkAndRisesALittleInLight() {
        XCTAssertEqual(phoneTokens(ink, .dark)[.deep], c("#000000"))
        XCTAssertEqual(phoneTokens(paper, .light)[.deep], c("#e6e6e6"))
        let night = table.theme("ttyl-dark").dark!
        let deep = phoneTokens(night, .dark)[.deep]
        XCTAssertLessThan(deep.r + deep.g + deep.b, night.bg.r + night.bg.g + night.bg.b)
    }

    func testDimOnTheMacsPaneStillReadsOnThePhonesCards() {
        for t in table.themes {
            for (scheme, p) in [t.shown(.dark), t.shown(.light)] {
                let v = phoneTokens(p, scheme)
                XCTAssertGreaterThanOrEqual(contrast(v[.dim], v[.surface]), 4.5, "\(t.id) \(scheme)")
            }
        }
    }
}
