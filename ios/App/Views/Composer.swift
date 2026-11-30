import SwiftUI

// The one composer the kit uses on every screen: a glass + on the left, a
// glass field, and a white send button that appears once there is text.

/// The glass text field of the composer.
struct ComposerField: View {
    @Binding var text: String
    var placeholder: String
    var lines = 4
    var focused: FocusState<Bool>.Binding?
    var onSubmit: (() -> Void)?

    var body: some View {
        let field = TextField(placeholder, text: $text, axis: .vertical)
            .lineLimit(1...lines)
            .font(.system(size: 16))
            .padding(.horizontal, 18)
            .padding(.vertical, 13)
            .frame(minHeight: 48)
            .glass(RoundedRectangle(cornerRadius: 24, style: .continuous))
        if let focused {
            field
                .focused(focused)
                .submitLabel(.send)
                .onSubmit { onSubmit?() }
        } else {
            field
        }
    }
}

/// The white circle with an up arrow.
struct SendIcon: View {
    var body: some View {
        Image(systemName: "arrow.up")
            .font(.system(size: 17, weight: .bold))
            .foregroundStyle(Theme.bg)
            .frame(width: 48, height: 48)
            .background(Theme.text, in: Circle())
            .contentShape(Circle())
    }
}
