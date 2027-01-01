import UIKit
import WebKit
import SafariServices

/// MyClass iOS 轻量原生壳（兼容 iDroid 与真机 iPhone / iPad）：
/// - 自动探测校内 HTTPS（10.30.13.1）与校外公网（myclass.imst.xyz），并支持自定义局域网服务器；
/// - 内置校园根证书校验，无需在系统里手动安装描述文件；
/// - 随时四指轻点屏幕可唤出服务器切换与诊断面板，方便在 iDroid 里调试与切换环境。
final class MainViewController: UIViewController {

    private static let campusDefaultURL = "https://10.30.13.1/myclass"
    private static let publicDefaultURL = "https://myclass.imst.xyz/myclass"
    private static let savedServerKey = "myclass.ios.savedServerBase"

    private var webView: WKWebView!
    private let statusContainer = UIView()
    private let titleLabel = UILabel()
    private let statusLabel = UILabel()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let actionStack = UIStackView()
    private let logTextView = UITextView()

    private lazy var probeSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 4.0
        cfg.timeoutIntervalForResource = 5.0
        cfg.waitsForConnectivity = false
        return URLSession(configuration: cfg, delegate: CampusTrust.shared, delegateQueue: nil)
    }()

    private var currentBaseURL: String?
    private var diagnosticLines: [String] = []
    private var hasLoadedMainPage = false

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 7.0 / 255.0, green: 16.0 / 255.0, blue: 18.0 / 255.0, alpha: 1.0)
        setupWebView()
        setupStatusOverlay()
        setupSwitchGesture()
        appendLog("MyClass iOS 壳已启动（iOS \(UIDevice.current.systemVersion)，\(UIDevice.current.model)）")
        probeAndConnect()
    }

    private func setupWebView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.applicationNameForUserAgent = "MyClassiOSShell/1.0"

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.isOpaque = false
        wv.backgroundColor = view.backgroundColor
        wv.scrollView.backgroundColor = view.backgroundColor
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.allowsBackForwardNavigationGestures = false
        wv.navigationDelegate = self
        wv.uiDelegate = self
        view.addSubview(wv)

        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        self.webView = wv
    }

    private func setupStatusOverlay() {
        statusContainer.translatesAutoresizingMaskIntoConstraints = false
        statusContainer.backgroundColor = UIColor(red: 11.0 / 255.0, green: 19.0 / 255.0, blue: 36.0 / 255.0, alpha: 0.96)
        view.addSubview(statusContainer)

        NSLayoutConstraint.activate([
            statusContainer.topAnchor.constraint(equalTo: view.topAnchor),
            statusContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            statusContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            statusContainer.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        let card = UIStackView()
        card.translatesAutoresizingMaskIntoConstraints = false
        card.axis = .vertical
        card.alignment = .fill
        card.spacing = 14
        statusContainer.addSubview(card)

        NSLayoutConstraint.activate([
            card.centerYAnchor.constraint(equalTo: statusContainer.centerYAnchor),
            card.centerXAnchor.constraint(equalTo: statusContainer.centerXAnchor),
            card.leadingAnchor.constraint(greaterThanOrEqualTo: statusContainer.leadingAnchor, constant: 24),
            card.trailingAnchor.constraint(lessThanOrEqualTo: statusContainer.trailingAnchor, constant: -24),
            card.widthAnchor.constraint(lessThanOrEqualToConstant: 460)
        ])
        let widthPref = card.widthAnchor.constraint(equalTo: statusContainer.widthAnchor, constant: -48)
        widthPref.priority = .defaultHigh
        widthPref.isActive = true

        titleLabel.text = "MyClass 上课投屏平台"
        titleLabel.textColor = .white
        titleLabel.font = .boldSystemFont(ofSize: 22)
        titleLabel.textAlignment = .center

        spinner.color = UIColor(red: 56.0 / 255.0, green: 189.0 / 255.0, blue: 248.0 / 255.0, alpha: 1.0)
        spinner.startAnimating()

        statusLabel.text = "正在自动探测校内 / 校外服务器…"
        statusLabel.textColor = UIColor(red: 203.0 / 255.0, green: 213.0 / 255.0, blue: 225.0 / 255.0, alpha: 1.0)
        statusLabel.font = .systemFont(ofSize: 14)
        statusLabel.textAlignment = .center
        statusLabel.numberOfLines = 0

        actionStack.axis = .vertical
        actionStack.spacing = 10
        actionStack.distribution = .fillEqually

        let campusBtn = makeButton(title: "连接校内服务器（10.30.13.1）", primary: true) { [weak self] in
            self?.connectExplicit(base: Self.campusDefaultURL, save: false)
        }
        let publicBtn = makeButton(title: "连接校外公网（myclass.imst.xyz）", primary: false) { [weak self] in
            self?.connectExplicit(base: Self.publicDefaultURL, save: false)
        }
        let customBtn = makeButton(title: "自定义服务器地址 / 切换环境", primary: false) { [weak self] in
            self?.presentCustomServerPrompt()
        }
        let retryBtn = makeButton(title: "重新自动探测", primary: false) { [weak self] in
            self?.probeAndConnect()
        }
        [campusBtn, publicBtn, customBtn, retryBtn].forEach { actionStack.addArrangedSubview($0) }

        logTextView.isEditable = false
        logTextView.backgroundColor = UIColor(red: 7.0 / 255.0, green: 12.0 / 255.0, blue: 24.0 / 255.0, alpha: 1.0)
        logTextView.textColor = UIColor(red: 148.0 / 255.0, green: 163.0 / 255.0, blue: 184.0 / 255.0, alpha: 1.0)
        logTextView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        logTextView.layer.cornerRadius = 10
        logTextView.layer.borderWidth = 1
        logTextView.layer.borderColor = UIColor(white: 1.0, alpha: 0.12).cgColor
        logTextView.heightAnchor.constraint(equalToConstant: 120).isActive = true

        let tipLabel = UILabel()
        tipLabel.text = "提示：进入页面后，随时用「四指轻点屏幕」可重新打开此服务器切换与诊断面板。"
        tipLabel.textColor = UIColor(red: 100.0 / 255.0, green: 116.0 / 255.0, blue: 139.0 / 255.0, alpha: 1.0)
        tipLabel.font = .systemFont(ofSize: 12)
        tipLabel.textAlignment = .center
        tipLabel.numberOfLines = 0

        [titleLabel, spinner, statusLabel, actionStack, logTextView, tipLabel].forEach {
            card.addArrangedSubview($0)
        }
    }

    private func makeButton(title: String, primary: Bool, action: @escaping () -> Void) -> UIButton {
        let btn = UIButton(type: .system)
        btn.setTitle(title, for: .normal)
        btn.setTitleColor(.white, for: .normal)
        btn.titleLabel?.font = .systemFont(ofSize: 15, weight: primary ? .semibold : .medium)
        btn.backgroundColor = primary
            ? UIColor(red: 29.0 / 255.0, green: 111.0 / 255.0, blue: 232.0 / 255.0, alpha: 1.0)
            : UIColor(white: 1.0, alpha: 0.08)
        btn.layer.cornerRadius = 11
        btn.layer.borderWidth = 1
        btn.layer.borderColor = primary
            ? UIColor(red: 56.0 / 255.0, green: 189.0 / 255.0, blue: 248.0 / 255.0, alpha: 0.45).cgColor
            : UIColor(white: 1.0, alpha: 0.16).cgColor
        btn.heightAnchor.constraint(equalToConstant: 44).isActive = true
        btn.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return btn
    }

    private func setupSwitchGesture() {
        let fourTap = UITapGestureRecognizer(target: self, action: #selector(handleFourFingerTap))
        fourTap.numberOfTouchesRequired = 4
        view.addGestureRecognizer(fourTap)
    }

    @objc private func handleFourFingerTap() {
        presentQuickMenu()
    }

    private func presentQuickMenu() {
        let sheet = UIAlertController(
            title: "MyClass 服务器与诊断",
            message: "当前服务器：\(currentBaseURL ?? "未连接")",
            preferredStyle: .actionSheet
        )
        sheet.addAction(UIAlertAction(title: "校内服务器（10.30.13.1）", style: .default) { [weak self] _ in
            self?.connectExplicit(base: Self.campusDefaultURL, save: false)
        })
        sheet.addAction(UIAlertAction(title: "校外公网（myclass.imst.xyz）", style: .default) { [weak self] _ in
            self?.connectExplicit(base: Self.publicDefaultURL, save: false)
        })
        sheet.addAction(UIAlertAction(title: "输入自定义地址…", style: .default) { [weak self] _ in
            self?.presentCustomServerPrompt()
        })
        sheet.addAction(UIAlertAction(title: "刷新当前页面", style: .default) { [weak self] _ in
            self?.webView.reload()
        })
        sheet.addAction(UIAlertAction(title: "查看启动与网络日志", style: .default) { [weak self] _ in
            self?.statusContainer.isHidden = false
            self?.spinner.stopAnimating()
        })
        sheet.addAction(UIAlertAction(title: "取消", style: .cancel))
        if let pop = sheet.popoverPresentationController {
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        present(sheet, animated: true)
    }

    private func presentCustomServerPrompt() {
        let alert = UIAlertController(
            title: "自定义服务器地址",
            message: "例如 https://10.30.13.1/myclass 或 http://192.168.1.221:3458/myclass",
            preferredStyle: .alert
        )
        alert.addTextField { tf in
            tf.placeholder = "https://10.30.13.1/myclass"
            tf.keyboardType = .URL
            tf.autocapitalizationType = .none
            tf.autocorrectionType = .no
            tf.text = UserDefaults.standard.string(forKey: Self.savedServerKey) ?? self.currentBaseURL ?? Self.campusDefaultURL
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "清除自定义", style: .destructive) { [weak self] _ in
            UserDefaults.standard.removeObject(forKey: Self.savedServerKey)
            self?.probeAndConnect()
        })
        alert.addAction(UIAlertAction(title: "连接并记住", style: .default) { [weak self] _ in
            guard let raw = alert.textFields?.first?.text else { return }
            let cleaned = Self.normalizeBaseURL(raw)
            guard !cleaned.isEmpty else { return }
            self?.connectExplicit(base: cleaned, save: true)
        })
        present(alert, animated: true)
    }

    private static func normalizeBaseURL(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while s.hasSuffix("/") { s.removeLast() }
        if !s.isEmpty && !s.lowercased().hasPrefix("http://") && !s.lowercased().hasPrefix("https://") {
            s = "https://" + s
        }
        return s
    }

    private func probeAndConnect() {
        statusContainer.isHidden = false
        spinner.startAnimating()
        statusLabel.text = "正在自动探测校内 / 校外服务器…"

        var candidates: [String] = []
        if let saved = UserDefaults.standard.string(forKey: Self.savedServerKey), !saved.isEmpty {
            candidates.append(saved)
        }
        for fallback in [Self.campusDefaultURL, Self.publicDefaultURL] {
            if !candidates.contains(fallback) { candidates.append(fallback) }
        }
        probeNext(candidates: candidates, index: 0)
    }

    private func probeNext(candidates: [String], index: Int) {
        guard index < candidates.count else {
            DispatchQueue.main.async {
                self.spinner.stopAnimating()
                self.statusLabel.text = "未能自动连上校内或校外服务器，请检查 Wi-Fi 或手动选择/输入服务器地址。"
                self.appendLog("所有候选地址均不可达")
            }
            return
        }
        let base = candidates[index]
        if let host = URL(string: base)?.host {
            CampusTrust.shared.allowCustomHost(host)
        }
        guard let healthURL = URL(string: "\(base)/health") else {
            probeNext(candidates: candidates, index: index + 1)
            return
        }
        appendLog("探测 \(healthURL.absoluteString) …")
        var req = URLRequest(url: healthURL)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        probeSession.dataTask(with: req) { [weak self] _, response, error in
            guard let self = self else { return }
            if let http = response as? HTTPURLResponse, (200...399).contains(http.statusCode) {
                DispatchQueue.main.async {
                    self.appendLog("探测成功（HTTP \(http.statusCode)）：\(base)")
                    self.loadApp(base: base)
                }
            } else {
                let reason = error?.localizedDescription ?? "HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)"
                DispatchQueue.main.async {
                    self.appendLog("探测失败 \(base)：\(reason)")
                }
                self.probeNext(candidates: candidates, index: index + 1)
            }
        }.resume()
    }

    private func connectExplicit(base: String, save: Bool) {
        if save {
            UserDefaults.standard.set(base, forKey: Self.savedServerKey)
        }
        if let host = URL(string: base)?.host {
            CampusTrust.shared.allowCustomHost(host)
        }
        statusContainer.isHidden = false
        spinner.startAnimating()
        statusLabel.text = "正在打开 \(base) …"
        appendLog("手动连接：\(base)")
        loadApp(base: base)
    }

    private func loadApp(base: String) {
        currentBaseURL = base
        hasLoadedMainPage = false
        guard let url = URL(string: "\(base)/ios/") else {
            spinner.stopAnimating()
            statusLabel.text = "地址格式无效：\(base)"
            return
        }
        statusLabel.text = "正在加载页面 \(url.absoluteString) …"
        let req = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 20)
        webView.load(req)
    }

    private func appendLog(_ text: String) {
        let fmt = DateFormatter()
        fmt.dateFormat = "HH:mm:ss"
        let line = "[\(fmt.string(from: Date()))] \(text)"
        DispatchQueue.main.async {
            self.diagnosticLines.append(line)
            if self.diagnosticLines.count > 40 { self.diagnosticLines.removeFirst() }
            self.logTextView.text = self.diagnosticLines.joined(separator: "\n")
            let bottom = NSRange(location: max(0, self.logTextView.text.count - 1), length: 1)
            self.logTextView.scrollRangeToVisible(bottom)
        }
    }
}

// MARK: - WKNavigationDelegate

extension MainViewController: WKNavigationDelegate {

    func webView(
        _ webView: WKWebView,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        CampusTrust.shared.evaluateChallenge(challenge, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hasLoadedMainPage = true
        spinner.stopAnimating()
        statusContainer.isHidden = true
        appendLog("页面加载完成：\(webView.url?.absoluteString ?? "")")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if nsErr.code == NSURLErrorCancelled { return }
        spinner.stopAnimating()
        statusContainer.isHidden = false
        statusLabel.text = "页面加载失败：\(error.localizedDescription)"
        appendLog("加载失败(\(nsErr.code))：\(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let nsErr = error as NSError
        if nsErr.code == NSURLErrorCancelled { return }
        appendLog("导航异常(\(nsErr.code))：\(error.localizedDescription)")
        if !hasLoadedMainPage {
            spinner.stopAnimating()
            statusContainer.isHidden = false
            statusLabel.text = "页面加载失败：\(error.localizedDescription)"
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        appendLog("WebContent 进程被回收，正在自动重新加载…")
        webView.reload()
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        if scheme == "webcal" || scheme == "calshow" {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

// MARK: - WKUIDelegate

extension MainViewController: WKUIDelegate {

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            if navigationAction.targetFrame == nil {
                let scheme = (url.scheme ?? "").lowercased()
                if scheme == "http" || scheme == "https" {
                    let safari = SFSafariViewController(url: url)
                    present(safari, animated: true)
                } else {
                    UIApplication.shared.open(url, options: [:], completionHandler: nil)
                }
            }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: "提示", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: "确认", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = UIAlertController(title: prompt, message: nil, preferredStyle: .alert)
        alert.addTextField { tf in tf.text = defaultText }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }

    @available(iOS 15.0, *)
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        decisionHandler(.grant)
    }
}
