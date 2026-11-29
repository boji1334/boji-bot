import Foundation

// Keep the authenticated workspace and its downloads on the existing HTTPS origin.
// An external link is eligible for the system browser, not the app's web view.
enum NavigationPolicy {
    static let home = URL(string: "https://bot.boji1334.com/")!

    static let origin = "https://bot.boji1334.com"

    static func isSite(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "https"
            && url.host?.lowercased() == home.host
            && (url.port ?? 443) == 443
            && url.user == nil && url.password == nil
    }

    static func isSiteResource(_ url: URL) -> Bool {
        if isSite(url) { return true }
        guard url.scheme?.lowercased() == "blob",
              let ownerURL = URL(string: String(url.absoluteString.dropFirst(5))) else { return false }
        return isSite(ownerURL)
    }

    static func isExternalWebLink(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased(),
              !host.isEmpty, host != home.host, url.user == nil, url.password == nil else { return false }
        return scheme == "https" || scheme == "http"
    }

    static func downloadFilename(_ suggestedName: String) -> String {
        let leaf = (suggestedName.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
        let clean = leaf.components(separatedBy: .controlCharacters).joined()
            .trimmingCharacters(in: .whitespacesAndNewlines)
        var filename = ""
        var bytesLeft = 240
        for char in clean {
            let length = String(char).utf8.count
            if length > bytesLeft { break }
            filename.append(char)
            bytesLeft -= length
        }
        return ["", ".", "..", "/"].contains(filename) ? "download" : filename
    }
}
