import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

enum BudgetProvider: String, CaseIterable {
    case apple, google, passkey
    var failureTitle: String {
        switch self {
        case .apple: "Couldn’t sign in with Apple"
        case .google: "Couldn’t sign in with Google"
        case .passkey: "Couldn’t use this passkey"
        }
    }

    func failureMessage(_ error: Error) -> String {
        if let failure = error as? BudgetFailure { return failure.message }
        if error is URLError { return "Check your internet connection and try again." }
        if self == .passkey {
            return "Passkey sign-in is unavailable on this device right now. Try again later or use another sign-in method."
        }
        return "Try again or use another sign-in method."
    }

    var title: String {
        switch self {
        case .apple: "Continue with Apple"
        case .google: "Continue with Google"
        case .passkey: "Use a passkey"
        }
    }
}

/// Every hosted sign-in uses a fresh Budget state and verifier.
/// Neither the invitation nor the Budget session travels in a callback.
struct MobileAuthorization {
    private let verifier: String
    let state: String
    let challenge: String
    let url: URL

    init() throws {
        verifier = try Self.randomProof()
        state = try Self.randomProof()
        challenge = Self.urlSafe(Data(SHA256.hash(data: Data(verifier.utf8))))
        var target = URLComponents(string: BudgetServer.hosted.origin + "/auth/mobile/start")!
        target.queryItems = [.init(name: "challenge", value: challenge), .init(name: "state", value: state)]
        url = target.url!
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

    static func urlSafe(_ value: Data) -> String {
        value.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}
