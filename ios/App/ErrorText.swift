import Foundation

/// What went wrong, as the phone says it: a Mac it can't reach is about
/// Tailscale. The app and its share extension both say it this way.
func errorText(_ error: Error) -> String {
    let ns = error as NSError
    if ns.domain == NSURLErrorDomain {
        switch ns.code {
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed, NSURLErrorTimedOut,
             NSURLErrorCannotConnectToHost, NSURLErrorNotConnectedToInternet:
            return t("Can't reach the Mac. Is Tailscale on here and on the Mac?")
        case NSURLErrorAppTransportSecurityRequiresSecureConnection:
            return t("Turn on MagicDNS in Tailscale so the phone can reach the Mac by name.")
        default: break
        }
    }
    return error.localizedDescription
}
