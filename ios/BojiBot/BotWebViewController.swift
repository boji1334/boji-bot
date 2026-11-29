import OSLog
import UIKit
import WebKit

final class BotWebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let logger = Logger(subsystem: "com.boji1334.bojibot", category: "Browser")
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let retryPanel = UIStackView()
    private var pendingCompletion: CompletionRoute?
    private var lastPage = NavigationPolicy.home
    private var successfulSiteResponse = false
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var completedDownloads: [URL] = []

    private lazy var browser: WKWebView = {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        view.allowsLinkPreview = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        return view
    }()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        view.addSubview(browser)
        browser.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            browser.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            browser.topAnchor.constraint(equalTo: view.topAnchor),
            browser.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        let title = UILabel()
        title.text = "暂时连不上 Boji Bot"
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        let detail = UILabel()
        detail.text = "检查网络后重试。已保存的会话仍在服务器上。"
        detail.textColor = .secondaryLabel
        detail.font = .preferredFont(forTextStyle: .subheadline)
        detail.adjustsFontForContentSizeCategory = true
        detail.numberOfLines = 0
        detail.textAlignment = .center
        let retry = UIButton(type: .system)
        retry.setTitle("重试", for: .normal)
        retry.addTarget(self, action: #selector(loadPage), for: .touchUpInside)
        retryPanel.axis = .vertical
        retryPanel.alignment = .center
        retryPanel.spacing = 12
        [title, detail, retry].forEach { retryPanel.addArrangedSubview($0) }
        retryPanel.isHidden = true
        retryPanel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(retryPanel)

        spinner.hidesWhenStopped = true
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)
        NSLayoutConstraint.activate([
            retryPanel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            retryPanel.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            retryPanel.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            retryPanel.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24),
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        loadPage()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        shareNextDownload()
    }

    @objc private func loadPage() {
        retryPanel.isHidden = true
        browser.isHidden = false
        spinner.startAnimating()
        // Reload by GET so retry does not re-submit a login or form POST.
        browser.load(URLRequest(url: lastPage, timeoutInterval: 35))
    }

    func openCompletion(_ route: CompletionRoute) {
        pendingCompletion = route
        loadViewIfNeeded()
        if retryPanel.isHidden { applyCompletionRoute() }
        else { loadPage() }
    }

    private func applyCompletionRoute() {
        guard let route = pendingCompletion, let url = browser.url, NavigationPolicy.isSite(url), successfulSiteResponse else { return }
        Task { @MainActor in
            let result = try? await browser.callAsyncJavaScript("""
                if (window.location.origin !== origin || !document.getElementById('app')) return false;
                window.location.hash = fragment;
                return true;
                """, arguments: ["origin": NavigationPolicy.origin, "fragment": route.fragment], in: nil, contentWorld: .defaultClient)
            if result as? Bool == true && pendingCompletion == route { pendingCompletion = nil }
        }
    }

    // Same-origin enrollment uses the existing HttpOnly session; no cookies are read or copied to native code.
    func enrollCompletion(_ settings: [String: Any]) async throws -> (Int, CompletionServerState?) {
        guard let url = browser.url, NavigationPolicy.isSite(url), successfulSiteResponse else { return (0, nil) }
        let result = try await browser.callAsyncJavaScript("""
            if (window.location.origin !== origin) return { code: 0 };
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 7500);
            try {
                const reply = await fetch('/amb/api/mobile/completion/enroll', {
                    method: 'PUT', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal,
                    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings)
                });
                return { code: reply.status, state: reply.ok ? await reply.json() : null };
            } finally { clearTimeout(timer); }
            """, arguments: ["origin": NavigationPolicy.origin, "settings": settings], in: nil, contentWorld: .defaultClient)
        guard let body = result as? [String: Any], let code = body["code"] as? Int else { return (0, nil) }
        guard code == 200, let payload = body["state"] as? [String: Any] else { return (code, nil) }
        let data = try JSONSerialization.data(withJSONObject: payload)
        return (code, try JSONDecoder().decode(CompletionServerState.self, from: data))
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        successfulSiteResponse = false
        if webView.url == nil { spinner.startAnimating() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        spinner.stopAnimating()
        retryPanel.isHidden = true
        browser.isHidden = false
        if let url = webView.url, NavigationPolicy.isSite(url), successfulSiteResponse {
            // No URL, request parameters, cookies, or page contents in the smoke-test log.
            lastPage = url
            logger.notice("Boji Bot HTTPS document loaded")
            applyCompletionRoute()
            CompletionSettings.shared.webPageReady()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        didFailPage(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        didFailPage(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // Recover the site without automatically replaying a message or other write.
        loadPage()
    }

    private func didFailPage(_ error: Error) {
        spinner.stopAnimating()
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        // WebKit interrupts page navigation when handing an attachment to WKDownload.
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        browser.isHidden = true
        retryPanel.isHidden = false
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        let isSiteResource = NavigationPolicy.isSiteResource(url)
        if action.shouldPerformDownload {
            return decisionHandler(isSiteResource ? .download : .cancel)
        }
        // The website controls its own embedded previews. This is not top-level navigation.
        if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) }
        if isSiteResource { return decisionHandler(.allow) }
        if NavigationPolicy.isExternalWebLink(url) {
            // A user-opened new window is handled by the UI delegate, not embedded.
            if action.targetFrame == nil { return decisionHandler(.allow) }
            if action.navigationType == .linkActivated && isSiteFrame(action.sourceFrame) {
                UIApplication.shared.open(url)
            }
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let response = navigation.response
        guard let url = response.url else { return decisionHandler(.cancel) }
        let isSiteResource = NavigationPolicy.isSiteResource(url)
        if navigation.isForMainFrame && !isSiteResource { return decisionHandler(.cancel) }
        let http = response as? HTTPURLResponse
        let disposition = http?.value(forHTTPHeaderField: "Content-Disposition")?
            .components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces).lowercased()
        if isSiteResource && (!navigation.canShowMIMEType || disposition == "attachment") {
            return decisionHandler(.download)
        }
        if navigation.isForMainFrame && NavigationPolicy.isSite(url), let status = http?.statusCode {
            successfulSiteResponse = (200..<300).contains(status)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.targetFrame == nil, isSiteFrame(action.sourceFrame),
              let url = action.request.url else { return nil }
        if NavigationPolicy.isSiteResource(url) {
            webView.load(action.request)
        } else if NavigationPolicy.isExternalWebLink(url) {
            UIApplication.shared.open(url)
        }
        return nil
    }

    private func isSiteFrame(_ frame: WKFrameInfo) -> Bool {
        frame.request.url.map(NavigationPolicy.isSiteResource) == true
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: "Boji Bot", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler() })
        if !isSiteFrame(frame) || !presentIfReady(alert) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: "Boji Bot", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        if !isSiteFrame(frame) || !presentIfReady(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                 defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: "Boji Bot", message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { [weak alert] _ in
            completionHandler(alert?.textFields?.first?.text)
        })
        if !isSiteFrame(frame) || !presentIfReady(alert) { completionHandler(nil) }
    }

    private func presentIfReady(_ controller: UIViewController) -> Bool {
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return false }
        present(controller, animated: true)
        return true
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(request.url.map(NavigationPolicy.isSite) == true ? .allow : .cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        if let url = response.url, !NavigationPolicy.isSiteResource(url) { return completionHandler(nil) }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            let destination = directory.appendingPathComponent(NavigationPolicy.downloadFilename(suggestedFilename))
            downloads[ObjectIdentifier(download)] = destination
            completionHandler(destination)
        } catch {
            completionHandler(nil)
            showDownloadError()
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let destination = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        completedDownloads.append(destination)
        shareNextDownload()
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let destination = downloads.removeValue(forKey: ObjectIdentifier(download)) {
            try? FileManager.default.removeItem(at: destination.deletingLastPathComponent())
        }
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        showDownloadError()
    }

    private func showDownloadError() {
        let alert = UIAlertController(title: "附件下载失败", message: "请返回会话重试。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default))
        _ = presentIfReady(alert)
    }

    private func shareNextDownload() {
        guard let file = completedDownloads.first else { return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        sheet.completionWithItemsHandler = { [weak self] _, _, _, _ in
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            DispatchQueue.main.async { self?.shareNextDownload() }
        }
        if presentIfReady(sheet) { completedDownloads.removeFirst() }
    }
}
