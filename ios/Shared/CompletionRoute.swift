import Foundation

struct CompletionRoute: Equatable, Sendable {
    enum Kind: String, Codable, Sendable { case chat, group }
    let kind: Kind
    let routeId: String
    let messageId: Int

    init?(kind: String, routeId: String, messageId: Int) {
        guard let kind = Kind(rawValue: kind),
              (1...80).contains(routeId.utf8.count),
              routeId.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95 }),
              (1...9_007_199_254_740_991).contains(messageId) else { return nil }
        self.kind = kind
        self.routeId = routeId
        self.messageId = messageId
    }

    init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == "bojibot", components.host == "completion",
              components.user == nil, components.password == nil, components.port == nil,
              components.query == nil, components.fragment == nil else { return nil }
        let parts = components.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 4, parts[0].isEmpty, let message = Int(parts[3]), String(message) == parts[3] else { return nil }
        self.init(kind: String(parts[1]), routeId: String(parts[2]), messageId: message)
    }

    init?(notice: [AnyHashable: Any]) {
        guard notice["bojiCompletion"] as? Int == 1, let kind = notice["kind"] as? String,
              let route = notice["routeId"] as? String, let message = notice["messageId"] as? Int else { return nil }
        self.init(kind: kind, routeId: route, messageId: message)
    }

    var fragment: String { "/\(kind.rawValue)/\(routeId)/result/\(messageId)" }
    var activityURL: URL { URL(string: "bojibot://completion/\(kind.rawValue)/\(routeId)/\(messageId)")! }
}
