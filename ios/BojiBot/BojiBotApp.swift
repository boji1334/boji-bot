import SwiftUI

@main
struct BojiBotApp: App {
    var body: some Scene {
        WindowGroup {
            BotBrowser()
                // WebKit manages focus and the webpage's viewport when the keyboard opens.
                .ignoresSafeArea(.keyboard)
        }
    }
}

private struct BotBrowser: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> BotWebViewController {
        BotWebViewController()
    }

    func updateUIViewController(_ controller: BotWebViewController, context: Context) {}
}
