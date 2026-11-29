import Foundation

func check(_ ok: @autoclosure () -> Bool, _ message: String) {
    guard ok() else { fatalError(message) }
}
func url(_ string: String) -> URL { URL(string: string)! }

check(NavigationPolicy.isSite(NavigationPolicy.home), "The actual Boji Bot endpoint must load")
check(NavigationPolicy.isSite(url("https://BOT.BOJI1334.COM:443/__amb/login")), "Login is same-origin")
check(NavigationPolicy.isSite(url("https://bot.boji1334.com/#/group/example")), "Group routes remain same-origin")
for candidate in [
    "http://bot.boji1334.com/", "https://bot.boji1334.com:8443/",
    "https://bot.boji1334.com.example.org/", "https://example.org/bot.boji1334.com",
    "https://example.org@bot.boji1334.com/", "https://bot.boji1334.com@example.org/",
    "file:///tmp/private", "about:blank"
] {
    check(!NavigationPolicy.isSite(url(candidate)), "Unexpected top-level origin: \(candidate)")
}
check(NavigationPolicy.isSiteResource(url("blob:https://bot.boji1334.com/id")), "Same-origin blob previews work")
check(!NavigationPolicy.isSiteResource(url("blob:https://example.org/id")), "Foreign blobs are outside the app origin")
check(NavigationPolicy.isExternalWebLink(url("https://example.org/")), "External HTTPS citations open in the system browser")
check(!NavigationPolicy.isExternalWebLink(url("http://bot.boji1334.com/")), "No downgrade for the app host")
check(!NavigationPolicy.isExternalWebLink(url("https://user@example.org/")), "Do not open URLs with user info")
check(!NavigationPolicy.isExternalWebLink(url("javascript:alert(1)")), "Do not open arbitrary URL schemes")
check(NavigationPolicy.downloadFilename("..\\folder/实验回执.xlsx") == "实验回执.xlsx", "Keep the leaf name of a localized attachment")
check(NavigationPolicy.downloadFilename("../..") == "download", "Guard against traversal")
check(NavigationPolicy.downloadFilename("/") == "download", "Reject root paths")
check(NavigationPolicy.downloadFilename("\r\n") == "download", "Reject control-only file names")
check(NavigationPolicy.downloadFilename(String(repeating: "测", count: 400)).utf8.count <= 240, "Cap filenames in bytes")
print("Navigation policy and download filename tests passed")

let chat = CompletionRoute(kind: "chat", routeId: "ea9abd78", messageId: 123)!
let group = CompletionRoute(kind: "group", routeId: "f2c52e5e-42df-4a13-aae4-825658f5f358", messageId: 987)!
check(chat.fragment == "/chat/ea9abd78/result/123", "Chat notifications focus the saved result")
check(group.fragment.hasSuffix("/result/987"), "Group activity focuses the saved result")
check(CompletionRoute(url: chat.activityURL) == chat && CompletionRoute(url: group.activityURL) == group, "Round-trip both widget links")
check(CompletionRoute(notice: ["bojiCompletion": 1, "kind": "chat", "routeId": "ea9abd78", "messageId": 123]) == chat, "Notification route works")
for candidate in ["bojibot://other/chat/id/1", "https://completion/chat/id/1", "bojibot://user@completion/chat/id/1", "bojibot://completion/chat/id/1?redirect=https://example.com", "bojibot://completion/chat/id/1#bad", "bojibot://completion/chat/%2f/1", "bojibot://completion/chat/id/0", "bojibot://completion/chat/id/01", "bojibot://completion/team/id/1", "bojibot://completion/chat/id/9007199254740992"] {
    check(CompletionRoute(url: url(candidate)) == nil, "Unexpected completion deeplink: \(candidate)")
}
print("Chat and group completion deeplink tests passed")
