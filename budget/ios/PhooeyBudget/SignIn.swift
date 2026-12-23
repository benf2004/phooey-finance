import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

@MainActor
final class BudgetSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let origin = "https://budget.phooey.foo"
    private var browser: ASWebAuthenticationSession?
    private var waiting: CheckedContinuation<URL, Error>?
    private weak var anchor: UIWindow?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor ?? ASPresentationAnchor()
    }

    private func randomProof() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let result = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, $0.count, $0.baseAddress!) }
        guard result == errSecSuccess else { throw BudgetFailure("Couldn’t start sign-in. Try again.") }
        return urlSafe(Data(bytes))
    }

    private func urlSafe(_ value: Data) -> String {
        value.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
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
            callback.path.isEmpty, callback.user == nil, callback.port == nil,
            states.count == 1, states.first?.value == state, codes.count == 1,
            let code = codes.first?.value, !code.isEmpty
        else {
            throw BudgetFailure("Authorization was interrupted. Try again.")
        }
        return code
    }

    /// The caller keeps the invitation until the recipient can review and accept it.
    /// Neither the invitation nor the Budget session travels in the browser callback.
    func start(invite: String?) async throws -> (token: String, expires: Date) {
        let verifier = try randomProof()
        let state = try randomProof()
        let challenge = urlSafe(Data(SHA256.hash(data: Data(verifier.utf8))))
        var url = URLComponents(string: origin + "/auth/mobile/start")!
        url.queryItems = [.init(name: "challenge", value: challenge), .init(name: "state", value: state)]
        let code = try await open(url.url!, host: "signin", state: state, ephemeral: true)
        let address = URL(string: origin + "/auth/mobile/exchange")!
        var request = URLRequest(url: address, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["code": code, "verifier": verifier])
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        let client = URLSession(configuration: config, delegate: DirectExchange(), delegateQueue: nil)
        defer { client.invalidateAndCancel() }
        let (bytes, response) = try await client.data(for: request)
        struct Reply: Decodable { let expires: TimeInterval }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
            let header = http.value(forHTTPHeaderField: "Set-Cookie"),
            let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: address)
                .first(where: { $0.name == "__Host-phooey_session" && $0.isSecure && $0.isHTTPOnly && $0.path == "/" }),
            cookie.domain == address.host, cookie.value.count == 43,
            let reply = try? JSONDecoder().decode(Reply.self, from: bytes)
        else {
            throw BudgetFailure("Sign-in expired or is unavailable. Please sign in again.")
        }
        return (cookie.value, Date(timeIntervalSince1970: reply.expires))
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

private final class DirectExchange: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
