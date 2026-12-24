#if !BUDGET_UI_TESTS
import AuthenticationServices
import GoogleSignIn
import SwiftUI

@MainActor
enum NativeAuthorization {
    private static let failed = BudgetFailure("Couldn’t finish sign-in. Try again or use another method.")

    static func authorize(
        _ method: BudgetProvider, _ options: JSON, _ second: Bool, controller: AuthorizationController
    ) async throws -> JSON {
        if method == .passkey {
            return try await passkey(options, second: second, controller: controller)
        }
        let nonce = options["nonce"].string
        guard !nonce.isEmpty else { throw failed }
        if method == .google {
            return ["identityToken": .string(try await google(options, nonce: nonce))]
        }
        let request = ASAuthorizationAppleIDProvider().createRequest()
        request.nonce = nonce
        guard case .appleID(let credential) = try await controller.performRequest(request),
            let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) })
        else { throw failed }
        return ["identityToken": .string(token)]
    }

    private static func google(_ options: JSON, nonce: String) async throws -> String {
        let server = options["serverClientID"].string
        guard let client = Bundle.main.object(forInfoDictionaryKey: "GIDClientID") as? String,
            client == options["clientID"].string, !server.isEmpty
        else { throw BudgetFailure("Google sign-in is unavailable. Use another method.") }
        guard var presenter = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive && $0.keyWindow != nil })?.keyWindow?.rootViewController
        else { throw failed }
        while let presented = presenter.presentedViewController { presenter = presented }
        let sdk = GIDSignIn.sharedInstance
        sdk.configuration = GIDConfiguration(clientID: client, serverClientID: server)
        // Only the Budget session should persist on this device.
        defer { sdk.signOut() }
        do {
            let result = try await sdk.signIn(withPresenting: presenter, hint: nil, additionalScopes: nil, nonce: nonce)
            guard let token = result.user.idToken?.tokenString else { throw failed }
            return token
        } catch let error as NSError where error.domain == kGIDSignInErrorDomain
            && error.code == GIDSignInError.canceled.rawValue {
            throw CancellationError()
        } catch { throw failed }
    }

    private static func decode(_ value: String) throws -> Data {
        let padded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            + String(repeating: "=", count: (4 - value.count % 4) % 4)
        guard let data = Data(base64Encoded: padded), !data.isEmpty else { throw failed }
        return data
    }

    private static func passkey(_ options: JSON, second: Bool, controller: AuthorizationController) async throws -> JSON {
        let rp = options["rpId"].string
        guard rp == URL(string: BudgetServer.hostedAccountOrigin)?.host else { throw failed }
        let challenge = try decode(options["challenge"].string)
        let ids = try options["allowCredentials"].array.map { try decode($0["id"].string) }
        guard !second || !ids.isEmpty else { throw failed }

        let platform = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rp)
            .createCredentialAssertionRequest(challenge: challenge)
        platform.allowedCredentials = ids.map { .init(credentialID: $0) }
        platform.userVerificationPreference = second ? .preferred : .required
        let external = ASAuthorizationSecurityKeyPublicKeyCredentialProvider(relyingPartyIdentifier: rp)
            .createCredentialAssertionRequest(challenge: challenge)
        external.allowedCredentials = ids.map {
            .init(credentialID: $0, transports: ASAuthorizationSecurityKeyPublicKeyCredentialDescriptor.Transport.allSupported)
        }
        external.userVerificationPreference = platform.userVerificationPreference

        let assertion: ASAuthorizationPublicKeyCredentialAssertion
        switch try await controller.performRequests([platform, external]) {
        case .passkeyAssertion(let credential): assertion = credential
        case .securityKeyAssertion(let credential): assertion = credential
        default: throw failed
        }
        func encoded(_ data: Data) -> JSON { .string(MobileAuthorization.urlSafe(data)) }
        let id = encoded(assertion.credentialID)
        var response: JSON = [
            "clientDataJSON": encoded(assertion.rawClientDataJSON),
            "authenticatorData": encoded(assertion.rawAuthenticatorData),
            "signature": encoded(assertion.signature),
        ]
        if let handle = assertion.userID, !handle.isEmpty { response["userHandle"] = encoded(handle) }
        return ["id": id, "rawId": id, "type": "public-key", "response": response, "clientExtensionResults": [:]]
    }
}
#endif
