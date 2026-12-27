import Foundation

/// The nine clip glyphs from the desktop app (app/src/lib/glyphs.tsx):
/// 2 pt strokes on a 24 pt grid, picked by a mate's slot. Never animated
/// themselves (compliance rule 7); only the bubble around them floats.
public enum Glyph {
    public enum Shape: Equatable, Sendable {
        case path(String)
        case rect(x: Double, y: Double, w: Double, h: Double, rx: Double)
        case circle(cx: Double, cy: Double, r: Double)
    }

    public static let names = [
        "loop", "binder", "bulldog", "butterfly", "hair pin",
        "bag clip", "cable clip", "money clip", "spring clip",
    ]

    public static let all: [[Shape]] = [
        [.path("M9.5 7v9.5a2.5 2.5 0 0 0 5 0V5.5a4 4 0 0 0-8 0V17a5.5 5.5 0 0 0 11 0V8")],
        [.path("M5 13h14l-1.6 6.2a1 1 0 0 1-1 .8H7.6a1 1 0 0 1-1-.8z"),
         .path("M8 13 6.5 4.5h3.5L11 13M16 13l1.5-8.5H14L13 13")],
        [.rect(x: 4, y: 12, w: 16, h: 7, rx: 2),
         .path("M7 12V8.5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 17 8.5V12"),
         .path("M10 4h4")],
        [.path("M12 12C10.5 6 5 4.5 4.5 8.5S9 12 12 12Zm0 0c1.5-6 7-7.5 7.5-3.5S15 12 12 12Zm0 0v8")],
        [.path("M9 3v15.5a2 2 0 0 0 4 0V15l2-1.5-2-1.5 2-1.5-2-1.5 2-1.5-2-1.5V3")],
        [.rect(x: 3, y: 9.5, w: 18, h: 5, rx: 2.5),
         .circle(cx: 6, cy: 12, r: 1),
         .path("M10 12h8")],
        [.circle(cx: 12, cy: 10, r: 5),
         .path("M6 15.5h12v3H6zM12 15.5V15")],
        [.path("M19 7H7a3 3 0 0 0 0 6h12M19 10H8M5 17h14")],
        [.path("M7.5 3 10 21M16.5 3 14 21"),
         .circle(cx: 12, cy: 11.5, r: 2.2)],
    ]

    /// The Captain's cap, on the same grid and stroke. The desktop draws the
    /// same path (app/src/components/TalkIcon.tsx, `CAPTAIN_PATH`).
    public static let captain = "M5.5 14 2.5 9.5C5 6.5 8.5 5 12 5s7 1.5 9.5 4.5L18.5 14M5.5 14c4-1.3 9-1.3 13 0l1.5 5c-2.5-1.2-5.2-1.7-8-1.7S6.5 17.8 4 19zM12 9v.5"

    /// The desktop tints for dark mode, by slot.
    public static let tints: [UInt32] = [
        0x6CB4FF, 0x5FD3A7, 0xF2B451, 0xF27BA3, 0xA98BFF,
        0x4FCFD6, 0xFF8F6B, 0xB4D660, 0xD8C29A,
    ]

    /// The same tints for light mode (docs/DESIGN.md, "Mate identity").
    public static let lightTints: [UInt32] = [
        0x1F6FD1, 0x16845C, 0x9A6410, 0xB23A66, 0x6446C8,
        0x0E7E86, 0xB44A26, 0x5D7A10, 0x7D6740,
    ]

    public static func shapes(slot: Int) -> [Shape] { all[((slot % 9) + 9) % 9] }
    public static func tint(slot: Int) -> UInt32 { tints[((slot % 9) + 9) % 9] }
}

/// One drawing step, in absolute coordinates.
public enum PathOp: Equatable, Sendable {
    case move(Double, Double)
    case line(Double, Double)
    case cubic(Double, Double, Double, Double, Double, Double)
    case close
}

/// A small SVG path-data parser: M L H V C S A Z, absolute and relative.
/// Enough for the glyphs; arcs become cubic curves.
public enum SVGPath {
    public static func parse(_ d: String) -> [PathOp] {
        var tokens = Tokens(Array(d.unicodeScalars))
        var ops: [PathOp] = []
        var cx = 0.0, cy = 0.0          // current point
        var sx = 0.0, sy = 0.0          // subpath start
        var lastCtrl: (Double, Double)? // for S
        var cmd: Character = "M"

        while true {
            var fresh = false
            if let c = tokens.peekCommand() {
                tokens.skipCommand()
                cmd = c
                fresh = true
            } else if !tokens.hasNumber {
                break
            }
            let rel = cmd.isLowercase
            let ox = rel ? cx : 0, oy = rel ? cy : 0
            switch cmd.lowercased() {
            case "m":
                guard let x = tokens.number(), let y = tokens.number() else { return ops }
                cx = ox + x; cy = oy + y; sx = cx; sy = cy
                ops.append(.move(cx, cy))
                lastCtrl = nil
                cmd = rel ? "l" : "L" // further pairs are lines
            case "l":
                guard let x = tokens.number(), let y = tokens.number() else { return ops }
                cx = ox + x; cy = oy + y
                ops.append(.line(cx, cy)); lastCtrl = nil
            case "h":
                guard let x = tokens.number() else { return ops }
                cx = ox + x
                ops.append(.line(cx, cy)); lastCtrl = nil
            case "v":
                guard let y = tokens.number() else { return ops }
                cy = oy + y
                ops.append(.line(cx, cy)); lastCtrl = nil
            case "c":
                guard let x1 = tokens.number(), let y1 = tokens.number(),
                      let x2 = tokens.number(), let y2 = tokens.number(),
                      let x = tokens.number(), let y = tokens.number() else { return ops }
                ops.append(.cubic(ox + x1, oy + y1, ox + x2, oy + y2, ox + x, oy + y))
                lastCtrl = (ox + x2, oy + y2)
                cx = ox + x; cy = oy + y
            case "s":
                guard let x2 = tokens.number(), let y2 = tokens.number(),
                      let x = tokens.number(), let y = tokens.number() else { return ops }
                let c1 = lastCtrl.map { (2 * cx - $0.0, 2 * cy - $0.1) } ?? (cx, cy)
                ops.append(.cubic(c1.0, c1.1, ox + x2, oy + y2, ox + x, oy + y))
                lastCtrl = (ox + x2, oy + y2)
                cx = ox + x; cy = oy + y
            case "a":
                guard let rx = tokens.number(), let ry = tokens.number(),
                      let rot = tokens.number(), let large = tokens.number(),
                      let sweep = tokens.number(),
                      let x = tokens.number(), let y = tokens.number() else { return ops }
                ops += arc(from: (cx, cy), to: (ox + x, oy + y), rx: rx, ry: ry,
                           rotation: rot, large: large != 0, sweep: sweep != 0)
                cx = ox + x; cy = oy + y; lastCtrl = nil
            case "z":
                // A number after Z without a command is malformed.
                if !fresh { return ops }
                ops.append(.close)
                cx = sx; cy = sy; lastCtrl = nil
            default:
                return ops
            }
        }
        return ops
    }

    /// An SVG elliptical arc as cubic curves (W3C SVG implementation notes F.6).
    static func arc(
        from p0: (Double, Double), to p1: (Double, Double), rx rxIn: Double, ry ryIn: Double,
        rotation: Double, large: Bool, sweep: Bool
    ) -> [PathOp] {
        if p0 == p1 { return [] }
        var rx = abs(rxIn), ry = abs(ryIn)
        if rx == 0 || ry == 0 { return [.line(p1.0, p1.1)] }
        let phi = rotation * Double.pi / 180
        let cosP = cos(phi), sinP = sin(phi)
        let dx = (p0.0 - p1.0) / 2, dy = (p0.1 - p1.1) / 2
        let x1 = cosP * dx + sinP * dy
        let y1 = -sinP * dx + cosP * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= lambda.squareRoot(); ry *= lambda.squareRoot() }
        let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let den = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var coef = (max(0, num) / den).squareRoot()
        if large == sweep { coef = -coef }
        let cxp = coef * rx * y1 / ry
        let cyp = -coef * ry * x1 / rx
        let ccx = cosP * cxp - sinP * cyp + (p0.0 + p1.0) / 2
        let ccy = sinP * cxp + cosP * cyp + (p0.1 + p1.1) / 2

        func angle(_ ux: Double, _ uy: Double, _ vx: Double, _ vy: Double) -> Double {
            let a = atan2(ux * vy - uy * vx, ux * vx + uy * vy)
            return a
        }
        let theta1 = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry)
        var dTheta = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry)
        if !sweep && dTheta > 0 { dTheta -= 2 * Double.pi }
        if sweep && dTheta < 0 { dTheta += 2 * Double.pi }

        let segments = max(1, Int((abs(dTheta) / (Double.pi / 2)).rounded(.up)))
        let delta = dTheta / Double(segments)
        let t = 4.0 / 3.0 * tan(delta / 4)
        var ops: [PathOp] = []
        var th = theta1
        func pt(_ a: Double) -> (Double, Double) {
            let x = rx * cos(a), y = ry * sin(a)
            return (cosP * x - sinP * y + ccx, sinP * x + cosP * y + ccy)
        }
        func deriv(_ a: Double) -> (Double, Double) {
            let x = -rx * sin(a), y = ry * cos(a)
            return (cosP * x - sinP * y, sinP * x + cosP * y)
        }
        for i in 0..<segments {
            let th2 = th + delta
            let a = pt(th), b = pt(th2)
            let da = deriv(th), db = deriv(th2)
            let end = i == segments - 1 ? p1 : b
            ops.append(.cubic(a.0 + t * da.0, a.1 + t * da.1, b.0 - t * db.0, b.1 - t * db.1, end.0, end.1))
            th = th2
        }
        return ops
    }

    struct Tokens {
        let s: [Unicode.Scalar]
        var i = 0
        init(_ s: [Unicode.Scalar]) { self.s = s }

        mutating func skipSeparators() {
            while i < s.count, s[i] == " " || s[i] == "," || s[i] == "\n" || s[i] == "\t" { i += 1 }
        }

        mutating func peekCommand() -> Character? {
            skipSeparators()
            guard i < s.count else { return nil }
            let c = Character(s[i])
            return "MmLlHhVvCcSsAaZz".contains(c) ? c : nil
        }

        mutating func skipCommand() { i += 1 }

        static func isDigit(_ c: Unicode.Scalar) -> Bool { c.value >= 48 && c.value <= 57 }

        var hasNumber: Bool {
            mutating get {
                skipSeparators()
                guard i < s.count else { return false }
                let c = s[i]
                return c == "-" || c == "+" || c == "." || Tokens.isDigit(c)
            }
        }

        mutating func number() -> Double? {
            skipSeparators()
            let start = i
            if i < s.count, s[i] == "-" || s[i] == "+" { i += 1 }
            var seenDot = false, seenDigit = false
            while i < s.count {
                let c = s[i]
                if Tokens.isDigit(c) { seenDigit = true; i += 1 }
                else if c == "." && !seenDot { seenDot = true; i += 1 }
                else if (c == "e" || c == "E") && seenDigit {
                    i += 1
                    if i < s.count, s[i] == "-" || s[i] == "+" { i += 1 }
                } else { break }
            }
            guard seenDigit else { i = start; return nil }
            var str = ""
            str.unicodeScalars.append(contentsOf: s[start..<i])
            return Double(str)
        }
    }
}
