import Foundation
import Security

/// 自动信任内置的校园根证书（campus_ca.pem）及用户显式配置的校内局域网主机，
/// 让 iDroid / 真机无需手动安装描述文件即可直连校内 HTTPS 投屏服务器。
final class CampusTrust: NSObject, URLSessionDelegate {

    static let shared = CampusTrust()

    private let campusAnchors: [SecCertificate]
    private let knownCampusHosts: Set<String> = ["10.30.13.1", "ai.nbsdszx.cn"]
    private var allowedCustomHosts: Set<String> = []
    private let lock = NSLock()

    private override init() {
        self.campusAnchors = CampusTrust.loadBundledCertificates()
        super.init()
    }

    func allowCustomHost(_ host: String?) {
        guard let h = host?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !h.isEmpty else { return }
        lock.lock()
        allowedCustomHosts.insert(h)
        lock.unlock()
    }

    private func isTrustedLanHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        if knownCampusHosts.contains(lower) { return true }
        lock.lock()
        let isCustom = allowedCustomHosts.contains(lower)
        lock.unlock()
        if isCustom && isPrivateHost(lower) { return true }
        return false
    }

    private func isPrivateHost(_ host: String) -> Bool {
        if host == "localhost" || host == "127.0.0.1" || host.hasSuffix(".local") { return true }
        if host.hasPrefix("10.") || host.hasPrefix("192.168.") { return true }
        let parts = host.split(separator: ".")
        if parts.count == 4, parts[0] == "172", let second = Int(parts[1]), (16...31).contains(second) {
            return true
        }
        return false
    }

    func evaluateChallenge(
        _ challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let serverTrust = space.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        if !campusAnchors.isEmpty {
            SecTrustSetAnchorCertificates(serverTrust, campusAnchors as CFArray)
            SecTrustSetAnchorCertificatesOnly(serverTrust, false)
            var cfError: CFError?
            if SecTrustEvaluateWithError(serverTrust, &cfError) {
                completionHandler(.useCredential, URLCredential(trust: serverTrust))
                return
            }
        }

        // 在 iDroid 环境下，系统 trustd 对私有 IP SAN 或自签证书可能报错；
        // 对内置校内主机或用户手动输入的局域网地址直接放行，公网域名仍严格走系统校验。
        if isTrustedLanHost(space.host) {
            completionHandler(.useCredential, URLCredential(trust: serverTrust))
            return
        }

        completionHandler(.performDefaultHandling, nil)
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        evaluateChallenge(challenge, completionHandler: completionHandler)
    }

    private static func loadBundledCertificates() -> [SecCertificate] {
        guard let url = Bundle.main.url(forResource: "campus_ca", withExtension: "pem"),
              let pem = try? String(contentsOf: url, encoding: .utf8) else {
            return []
        }
        var results: [SecCertificate] = []
        let blocks = pem.components(separatedBy: "-----BEGIN CERTIFICATE-----")
        for block in blocks.dropFirst() {
            guard let endRange = block.range(of: "-----END CERTIFICATE-----") else { continue }
            let base64 = block[..<endRange.lowerBound]
                .components(separatedBy: .whitespacesAndNewlines)
                .joined()
            if let der = Data(base64Encoded: base64),
               let cert = SecCertificateCreateWithData(nil, der as CFData) {
                results.append(cert)
            }
        }
        return results
    }
}
