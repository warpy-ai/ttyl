import XCTest
@testable import TtylKit

final class AgentsTests: XCTestCase {
    // Shaped like ttyld's GET /v1/agents on a Mac with Claude Code and Gemini CLI.
    let json = """
    [{"id":"claude","label":"Claude Code","maker":"Anthropic","installed":true,"effort":true,
      "models":[{"id":null,"label":"Default","hint":"the profile's model"},
                {"id":"opus","label":"Opus 5.5","hint":"Best for everyday, complex tasks"}]},
     {"id":"codex","label":"Codex","maker":"OpenAI","installed":false,"effort":true,
      "models":[{"id":"codex","label":"Codex","hint":"its default model"}]},
     {"id":"gemini","label":"Gemini CLI","maker":"Google","installed":true,"effort":false,
      "models":[{"id":"gemini","label":"Gemini","hint":"its default model"},
                {"id":"gemini/gemini-2.5-pro","label":"gemini-2.5-pro","hint":""}],
      "some_future_field":1}]
    """

    func agents() throws -> [AgentView] {
        try Wire.decoder().decode([AgentView].self, from: Data(json.utf8))
    }

    func testOffersWhatTheMacHasClaudeAlways() throws {
        let a = try agents()
        XCTAssertEqual(a.offered.map(\.id), ["claude", "gemini"])
        XCTAssertEqual(a[0].models[0].id, nil)
        XCTAssertTrue(a[0].effort)
        XCTAssertEqual(AgentView.fallback.offered.map(\.id), ["claude"])
    }

    func testAModelNamesItsAgent() throws {
        let a = try agents()
        XCTAssertEqual(a.agent(of: nil)?.id, "claude")
        XCTAssertEqual(a.agent(of: "opus")?.id, "claude")
        XCTAssertEqual(a.agent(of: "codex")?.id, "codex")
        XCTAssertEqual(a.agent(of: "gemini/gemini-2.5-pro")?.id, "gemini")
        XCTAssertEqual(a.title(of: nil), "Claude")
        XCTAssertEqual(a.title(of: "opus"), "Opus 5.5")
        XCTAssertEqual(a.title(of: "claude-opus-4-1"), "claude-opus-4-1")
        XCTAssertEqual(a.title(of: "gemini"), "Gemini")
        XCTAssertEqual(a.title(of: "gemini/gemini-2.5-pro"), "gemini-2.5-pro")
        XCTAssertEqual(a.title(of: "gemini/gemini-9"), "gemini-9")
        XCTAssertEqual(AgentView.fallback.title(of: "codex/gpt-5.5"), "codex/gpt-5.5")
    }

    func testAnOlderTtyldsAgentsStillOfferTheirDefault() throws {
        let old = #"[{"id":"codex","label":"Codex","maker":"OpenAI","installed":true},{"id":"claude","label":"Claude Code","maker":"Anthropic","installed":true}]"#
        let a = try Wire.decoder().decode([AgentView].self, from: Data(old.utf8))
        XCTAssertEqual(a[0].models, [ModelView(id: "codex", label: "Codex")])
        XCTAssertEqual(a[1].models.map(\.id), [nil])
        XCTAssertFalse(a[0].effort)
    }
}
