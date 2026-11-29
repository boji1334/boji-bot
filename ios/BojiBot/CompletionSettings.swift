import ActivityKit
import Security
import SwiftUI
import UIKit
import UserNotifications

// Keychain-only capability: this can edit one device's settings, never read Bot data.
private enum DeviceCredential {
    static func loadOrCreate() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.boji1334.bojibot.completion", kSecAttrAccount as String: "installation"]
        var find = query
        find[kSecReturnData as String] = true
        var existing: CFTypeRef?
        let result = SecItemCopyMatching(find as CFDictionary, &existing)
        if result == errSecSuccess, let data = existing as? Data, data.count == 32 { return hex(data) }
        guard result == errSecItemNotFound else { return nil }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return nil }
        let data = Data(bytes)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { return nil }
        return hex(data)
    }

    static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

struct CompletionServerState: Decodable {
    let configured: Bool
    let islandReady: Bool
    let announceReady: Bool
}

@MainActor
final class CompletionSettings: ObservableObject {
    static let shared = CompletionSettings()
    private typealias Live = Activity<CompletionActivityAttributes>
    @Published private(set) var island = UserDefaults.standard.bool(forKey: "completion.island")
    @Published private(set) var announce = UserDefaults.standard.bool(forKey: "completion.announce")
    @Published private(set) var islandAllowed = ActivityAuthorizationInfo().areActivitiesEnabled
    @Published private(set) var systemNoticeAllowed = false
    @Published private(set) var noticePermissionDenied = false
    @Published private(set) var pushRegistrationFailed = false
    @Published private(set) var synced = false
    @Published private(set) var status = "两项功能默认关闭。"
    @Published private(set) var server: CompletionServerState?
    private weak var web: BotWebViewController?
    private var pendingRoute: CompletionRoute?
    private var enrolled = UserDefaults.standard.bool(forKey: "completion.enrolled")
    private var noticePermissionChecked = false
    private var alertToken: String?
    private var startToken: String?
    private var liveTokens: [String: String] = [:]
    private var onActivity: [String: Task<Void, Never>] = [:]
    private var onPushToken: [String: Task<Void, Never>] = [:]
    private var onExpiry: [String: Task<Void, Never>] = [:]
    private var started = false
    private var dirty = false
    private var working: Task<Void, Never>?
    private var revision = 0
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieStorage = nil
        c.timeoutIntervalForRequest = 8
        c.timeoutIntervalForResource = 12
        c.urlCache = nil
        return URLSession(configuration: c, delegate: NoRedirect(), delegateQueue: nil)
    }()

    private init() {}

    func start() {
        guard !started else { return }
        started = true
        startToken = Live.pushToStartToken.map(DeviceCredential.hex)
        for activity in Live.activities { observe(activity) }
        Task { for await activity in Live.activityUpdates { observe(activity) } }
        Task {
            for await token in Live.pushToStartTokenUpdates {
                startToken = DeviceCredential.hex(token)
                if island { queueSync() }
            }
        }
        Task {
            for await allowed in ActivityAuthorizationInfo().activityEnablementUpdates {
                islandAllowed = allowed
                if island { queueSync() }
            }
        }
    }

    func attach(_ controller: BotWebViewController) {
        web = controller
        if let route = pendingRoute { controller.openCompletion(route); pendingRoute = nil }
    }

    func webPageReady() {
        if !enrolled && (island || announce) { queueSync() }
    }

    func open(_ route: CompletionRoute) {
        if let web { web.openCompletion(route) }
        else { pendingRoute = route }
    }

    func foreground() async {
        await refreshPermission()
        if island && islandAllowed { startToken = Live.pushToStartToken.map(DeviceCredential.hex) ?? startToken }
        if (announce && systemNoticeAllowed) || (island && islandAllowed) { UIApplication.shared.registerForRemoteNotifications() }
        for activity in Live.activities {
            if !island || activity.content.state.expiresAt <= Int(Date().timeIntervalSince1970) {
                await activity.end(nil, dismissalPolicy: .immediate)
            } else { observe(activity) }
        }
        queueSync()
    }

    private func refreshPermission() async {
        let authorization = await UNUserNotificationCenter.current().notificationSettings()
        noticePermissionChecked = true
        // Provisional/quiet notifications do not meet the user's spoken-alert requirement.
        systemNoticeAllowed = authorization.authorizationStatus == .authorized && authorization.alertSetting == .enabled
        noticePermissionDenied = authorization.authorizationStatus == .denied || (authorization.authorizationStatus == .authorized && authorization.alertSetting != .enabled)
        islandAllowed = ActivityAuthorizationInfo().areActivitiesEnabled
    }

    func setIsland(_ enabled: Bool) {
        island = enabled
        UserDefaults.standard.set(enabled, forKey: "completion.island")
        if enabled {
            startToken = Live.pushToStartToken.map(DeviceCredential.hex) ?? startToken
            if islandAllowed { UIApplication.shared.registerForRemoteNotifications() }
        } else {
            Task { for activity in Live.activities { await activity.end(nil, dismissalPolicy: .immediate) } }
        }
        queueSync()
    }

    func setAnnounce(_ enabled: Bool) {
        announce = enabled
        UserDefaults.standard.set(enabled, forKey: "completion.announce")
        if enabled {
            Task {
                let center = UNUserNotificationCenter.current()
                // Siri's Announce Notifications is a separate system/user preference.
                _ = try? await center.requestAuthorization(options: [.alert, .sound])
                await refreshPermission()
                if announce && systemNoticeAllowed { UIApplication.shared.registerForRemoteNotifications() }
                queueSync()
            }
        } else {
            Task {
                let center = UNUserNotificationCenter.current()
                let notices = await center.deliveredNotifications().filter { CompletionRoute(notice: $0.request.content.userInfo) != nil }
                center.removeDeliveredNotifications(withIdentifiers: notices.map { $0.request.identifier })
            }
        }
        queueSync()
    }

    func registered(_ token: Data) {
        pushRegistrationFailed = false
        let value = DeviceCredential.hex(token)
        if alertToken != value {
            alertToken = value
            if announce { queueSync() }
        }
    }

    func registrationFailed() {
        alertToken = nil
        pushRegistrationFailed = true
        if announce || island { queueSync() }
    }

    private func observe(_ activity: Live) {
        let receipt = activity.attributes.receiptId
        guard UUID(uuidString: receipt) != nil, onActivity[receipt] == nil else { return }
        if !island || activity.content.state.expiresAt <= Int(Date().timeIntervalSince1970) {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
            return
        }
        if let token = activity.pushToken {
            liveTokens[receipt] = DeviceCredential.hex(token)
            queueSync()
        }
        onPushToken[receipt] = Task {
            for await token in activity.pushTokenUpdates {
                liveTokens[receipt] = DeviceCredential.hex(token)
                queueSync()
            }
        }
        onActivity[receipt] = Task {
            for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
                liveTokens.removeValue(forKey: receipt)
                onPushToken.removeValue(forKey: receipt)?.cancel()
                onExpiry.removeValue(forKey: receipt)?.cancel()
                onActivity.removeValue(forKey: receipt)
                return
            }
        }
        onExpiry[receipt] = Task {
            let seconds = max(0, min(120, activity.content.state.expiresAt - Int(Date().timeIntervalSince1970)))
            try? await Task.sleep(for: .seconds(seconds))
            if !Task.isCancelled { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    private func queueSync() {
        revision += 1
        dirty = true
        if working != nil { return }
        guard island || announce || enrolled else {
            status = "两项提醒都已关闭。"
            synced = true
            return
        }
        synced = false
        status = "正在同步提醒设置…"
        working = Task {
            let app = UIApplication.shared
            let budget = app.beginBackgroundTask(withName: "Boji Bot completion registration", expirationHandler: nil)
            defer { if budget != .invalid { app.endBackgroundTask(budget) }; working = nil }
            while dirty && !Task.isCancelled {
                dirty = false
                await synchronize(revision)
            }
        }
    }

    private func synchronize(_ requested: Int) async {
        guard let key = DeviceCredential.loadOrCreate() else {
            status = "设备注册暂不可用；请解锁手机后重试。"
            synced = false
            return
        }
        var body: [String: Any] = ["island": island, "announce": announce,
            "modern": ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 18,
            "live": liveTokens.sorted(by: { $0.key < $1.key }).prefix(16).map { ["id": $0.key, "token": $0.value] }]
        if island { body["startToken"] = islandAllowed ? (startToken as Any?) : NSNull() }
        if announce {
            if noticePermissionChecked && !systemNoticeAllowed { body["alertToken"] = NSNull() }
            else if let alertToken { body["alertToken"] = alertToken }
        }
        do {
            var code = 401
            var state: CompletionServerState?
            if enrolled {
                let url = URL(string: "/amb/api/mobile/completion/device", relativeTo: NavigationPolicy.home)!.absoluteURL
                var request = URLRequest(url: url)
                request.httpMethod = "PUT"
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
                request.httpBody = try JSONSerialization.data(withJSONObject: body)
                let (data, response) = try await session.data(for: request)
                code = (response as? HTTPURLResponse)?.statusCode ?? 0
                if code == 200 { state = try JSONDecoder().decode(CompletionServerState.self, from: data) }
            }
            if !enrolled || code == 401 {
                guard let web else { setStatus("请先打开 App 登录 Boji Bot，再同步提醒。", requested); return }
                body["key"] = key
                (code, state) = try await web.enrollCompletion(body)
            }
            if code == 200, let state, state.configured {
                enrolled = true
                UserDefaults.standard.set(true, forKey: "completion.enrolled")
                guard requested == revision else { return }
                server = state
                synced = true
                status = "已同步到 Boji Bot。"
            } else if code == 404 || (code == 200 && state?.configured == false) {
                setStatus("服务器尚未启用 Apple 推送。", requested)
            } else if code == 401 || code == 0 {
                setStatus("请先登录 Boji Bot，再同步提醒。", requested)
            } else {
                setStatus("提醒设置尚未同步（\(code)）；请稍后重试。", requested)
            }
        } catch {
            setStatus("提醒设置尚未同步；请在联网后重试。", requested)
        }
    }

    private func setStatus(_ message: String, _ requested: Int) {
        guard requested == revision else { return }
        synced = false
        server = nil
        status = message
    }
}

@MainActor
final class BojiPushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        CompletionSettings.shared.start()
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        CompletionSettings.shared.registered(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        CompletionSettings.shared.registrationFailed()
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        guard CompletionRoute(notice: notification.request.content.userInfo) != nil,
              await CompletionSettings.shared.announce else { return [] }
        return [.banner, .list, .sound]
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let route = CompletionRoute(notice: response.notification.request.content.userInfo) else { return }
        await CompletionSettings.shared.open(route)
    }
}
