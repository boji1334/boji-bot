import SwiftUI
import UIKit

@main
struct BojiBotApp: App {
    @UIApplicationDelegateAdaptor(BojiPushDelegate.self) private var pushDelegate
    @ObservedObject private var completion = CompletionSettings.shared
    @Environment(\.scenePhase) private var scenePhase
    @State private var showingAlerts = false

    var body: some Scene {
        WindowGroup {
            VStack(spacing: 0) {
                HStack {
                    Spacer()
                    Button { showingAlerts = true } label: {
                        Label("完成提醒", systemImage: completion.island || completion.announce ? "bell.badge" : "bell")
                            .font(.subheadline)
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 36)
                    .accessibilityIdentifier("boji-completion-settings")
                }
                .background(.regularMaterial)
                BotBrowser()
            }
            // WebKit manages focus and the webpage's viewport when the keyboard opens.
            .ignoresSafeArea(.keyboard)
            .sheet(isPresented: $showingAlerts) { CompletionPreferences(completion: completion) }
            .task(id: scenePhase) { if scenePhase == .active { await completion.foreground() } }
            .onOpenURL { url in
                if let route = CompletionRoute(url: url) { completion.open(route) }
            }
        }
    }
}

private struct BotBrowser: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> BotWebViewController {
        let controller = BotWebViewController()
        CompletionSettings.shared.attach(controller)
        return controller
    }

    func updateUIViewController(_ controller: BotWebViewController, context: Context) {}
}

private struct CompletionPreferences: View {
    @ObservedObject var completion: CompletionSettings
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle(isOn: Binding(get: { completion.island }, set: completion.setIsland)) {
                        Label("灵动岛完成提醒", systemImage: "capsule.portrait")
                    }
                    .accessibilityIdentifier("boji-island-switch")
                    if completion.island && !completion.islandAllowed {
                        Text("请在 iPhone 设置中允许 Boji Bot 的实时活动。")
                    } else if completion.island && completion.server?.configured == true && completion.server?.islandReady != true {
                        Text("等待实时活动注册；请检查签名和实时活动权限。")
                    }
                } footer: { Text("结果保存后短暂显示 Bot 名称，轻点可回到对应会话。") }

                Section {
                    Toggle(isOn: Binding(get: { completion.announce }, set: completion.setAnnounce)) {
                        Label("AirPods 播报完成提醒", systemImage: "airpodspro")
                    }
                    .accessibilityIdentifier("boji-announce-switch")
                    if completion.announce && completion.noticePermissionDenied {
                        Button("打开 iPhone 通知设置") {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                        }
                    } else if completion.announce && completion.server?.configured == true && completion.server?.announceReady != true {
                        Text("等待 iPhone 推送注册；请检查通知权限和签名。")
                    }
                } footer: { Text("锁屏时由 Siri 播报。还要在 iPhone 的「播报通知」中允许耳机和 Boji Bot 播报；系统专注模式等设置可能影响送达。") }

                Section("连接状态") {
                    Text(completion.status)
                    if completion.pushRegistrationFailed && (completion.island || completion.announce) {
                        Text("iPhone 推送注册未成功；请检查网络和 App 的 Apple 推送签名权限。")
                            .foregroundStyle(.secondary)
                    }
                    if completion.island || completion.announce || !completion.synced {
                        Button("重新同步") { Task { await completion.foreground() } }
                    }
                }
            }
            .navigationTitle("完成提醒")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
    }
}
