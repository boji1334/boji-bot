import ActivityKit
import Foundation

struct CompletionActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let kind: String
        let routeId: String
        let messageId: Int
        let botName: String
        let expiresAt: Int

        var route: CompletionRoute? { CompletionRoute(kind: kind, routeId: routeId, messageId: messageId) }
    }
    let receiptId: String
}
