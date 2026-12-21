import SwiftUI
import TtylKit

/// A project's Captain chat (canvas I2): where a project opens.
struct CaptainScreen: View {
    let n: Int

    var body: some View {
        Text(verbatim: "Captain \(n)")
    }
}
