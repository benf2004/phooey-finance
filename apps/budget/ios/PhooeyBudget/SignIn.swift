import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

@MainActor
final class BudgetSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var browser: ASWebAuthenticationSession?
    private var waiting: CheckedContinuation<URL, Error>?
    private weak var anchor: UIWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }

    private func finish(_ result: Result<URL, Error>) {
        let pending = waiting
        waiting = nil
        browser = nil
        pending?.resume(with: result)
    }

    private func open(_ address: URL, host: String, state: String, ephemeral: Bool) async throws -> String {
        guard browser == nil else { throw BudgetFailure("Finish signing in first.") }
        anchor =
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive && $0.keyWindow != nil }?.keyWindow
        guard anchor != nil else { throw BudgetFailure("Open Budget to continue.") }
        let callback: URL = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                waiting = continuation
                let auth = ASWebAuthenticationSession(url: address, callbackURLScheme: "phooeybudget") { url, error in
                    Task { @MainActor in
                        if let url {
                            self.finish(.success(url))
                        } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                            self.finish(.failure(error ?? CancellationError()))
                        } else {
                            self.finish(
                                .failure(BudgetFailure("Couldn’t finish sign-in. Check your connection and try again."))
                            )
                        }
                    }
                }
                auth.presentationContextProvider = self
                auth.prefersEphemeralWebBrowserSession = ephemeral
                browser = auth
                if !auth.start() { finish(.failure(BudgetFailure("Couldn’t open the sign-in window."))) }
            }
        } onCancel: {
            Task { @MainActor in
                self.browser?.cancel()
                self.finish(.failure(CancellationError()))
            }
        }
        try Task.checkCancellation()
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let states = items.filter { $0.name == "state" }
        let codes = items.filter { $0.name == "code" }
        guard callback.scheme == "phooeybudget", callback.host == host,
            callback.path.isEmpty, callback.user == nil, callback.password == nil, callback.port == nil,
            callback.fragment == nil,
            states.count == 1, states.first?.value == state, codes.count == 1,
            let code = codes.first?.value, !code.isEmpty
        else {
            throw BudgetFailure("Authorization was interrupted. Try again.")
        }
        return code
    }

    func start(_ provider: BudgetProvider? = nil, http: BudgetHTTP) async throws -> Credential {
        let proof = try MobileAuthorization(provider: provider)
        #if BUDGET_UI_TESTS
            throw CancellationError()
        #else
            let address = try await proof.browserURL(http: http)
            let code = try await open(address, host: "signin", state: proof.state, ephemeral: true)
            return try await proof.exchange(code, http: http)
        #endif
    }

    func authorizeLunchFlow(_ link: String) async throws -> String {
        guard let destination = URLComponents(string: link),
            destination.scheme == "https", destination.host == "www.lunchflow.app",
            destination.path == "/api/platform/oauth/authorize",
            let state = destination.queryItems?.first(where: { $0.name == "state" })?.value,
            state.contains(".ios."), let url = destination.url
        else {
            throw BudgetFailure("Lunch Flow is unavailable. Refresh the connection and try again.")
        }
        let code = try await open(url, host: "lunchflow", state: state, ephemeral: false)
        var payload = URLComponents()
        payload.queryItems = [.init(name: "state", value: state), .init(name: "code", value: code)]
        return (payload.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
    }
}

enum BudgetProvider: String, CaseIterable {
    case apple, google, passkey
    var title: String {
        switch self {
        case .apple: "Continue with Apple"
        case .google: "Continue with Google"
        case .passkey: "Use a passkey"
        }
    }
}

/// Shared by system provider authorization and first-party email sign-in.
/// Neither the invitation nor the Budget session travels in a callback.
struct MobileAuthorization {
    private let verifier: String
    let state: String
    let url: URL

    init(provider: BudgetProvider? = nil) throws {
        verifier = try Self.randomProof()
        state = try Self.randomProof()
        let challenge = Self.urlSafe(Data(SHA256.hash(data: Data(verifier.utf8))))
        var target = URLComponents(string: BudgetServer.hosted.origin + "/auth/mobile/start")!
        if let provider { target.path += "/" + provider.rawValue }
        target.queryItems = [.init(name: "challenge", value: challenge), .init(name: "state", value: state)]
        url = target.url!
    }

    /// Older hosted releases only expose the generic browser entry. In that
    /// case let the user choose their provider on Phooey Account rather than
    /// opening a missing page. Never fall back for auth or service errors.
    func browserURL(http: BudgetHTTP) async throws -> URL {
        guard url.path != "/auth/mobile/start" else { return url }
        let probe = try await http.request(url.absoluteString)
        if probe.status == 404 || probe.status == 405 {
            var fallback = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            fallback.path = "/auth/mobile/start"
            return fallback.url!
        }
        guard probe.status == 303,
            let redirect = probe.http.value(forHTTPHeaderField: "Location"),
            let destination = URLComponents(string: redirect),
            destination.scheme == "https", destination.host == "account.phooey.foo",
            destination.port == nil, destination.user == nil, destination.password == nil,
            destination.path == "/cloud/budget", destination.fragment == nil
        else { throw BudgetFailure("Couldn’t start sign-in. Try again.") }
        // The system browser must initiate its own request to obtain the
        // browser-bound cookie. Do not navigate to the native probe's nonce.
        return url
    }

    func exchange(_ code: String, http: BudgetHTTP) async throws -> Credential {
        let invalid = BudgetFailure("Sign-in expired or is unavailable. Please sign in again.")
        guard code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else { throw invalid }
        let result = try await http.request(
            BudgetServer.hosted.origin + "/auth/mobile/exchange", method: "POST",
            body: try JSONEncoder().encode(["code": code, "verifier": verifier]))
        guard result.status == 200 else { throw invalid }
        let session = try result.cookie(BudgetServer.hosted.cookieName)
        let expires = Date(timeIntervalSince1970: result.json["expires"].double)
        let key = Credential(token: session.value, expires: min(expires, session.expires))
        guard key.validToken else { throw invalid }
        return key
    }

    private static func randomProof() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let result = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
        guard result == errSecSuccess else { throw BudgetFailure("Couldn’t start sign-in. Try again.") }
        return urlSafe(Data(bytes))
    }

    private static func urlSafe(_ value: Data) -> String {
        value.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
