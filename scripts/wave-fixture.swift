// Prints the phone's voice wave (TtylKit's VoiceWave) as JSON: the stops of
// every tint slot, and the lit dots of a 60 by 12 wave at two phases.
// app/src/lib/wave.test.ts holds the desktop's port to it. From the repo root:
//
//   swiftc -parse-as-library ios/TtylKit/Sources/TtylKit/Voice.swift scripts/wave-fixture.swift -o /tmp/wave-fixture
//   /tmp/wave-fixture > app/src/lib/wave.fixture.json

import Foundation

@main
struct WaveFixture {
    static func main() {
        let columns = 60, rows = 12
        let stops = (0..<9).map { "\(VoiceWave.stops(from: $0))" }
        let phases = [(time: 0.6, level: 0.6), (time: 2.25, level: 1.0)].map { p in
            let dots = VoiceWave.dots(columns: columns, rows: rows, time: p.time, level: p.level, stops: 3)
                .map { "[\($0.column),\($0.row),\($0.stop),\(($0.strength * 1e9).rounded() / 1e9)]" }
            return "{\"time\":\(p.time),\"level\":\(p.level),\"dots\":[\(dots.joined(separator: ","))]}"
        }
        print("{\"columns\":\(columns),\"rows\":\(rows),\"stops\":[\(stops.joined(separator: ","))],\"phases\":[\(phases.joined(separator: ","))]}")
    }
}
