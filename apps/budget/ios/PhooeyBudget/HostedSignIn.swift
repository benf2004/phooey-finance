import Foundation

/// Mirrors the two independent authorization challenges in budget-domain.ts and
/// control.ts. Redirects are *validated*, never followed automatically. Only the
/// fixed first-party portal gets the password, and no portal cookie reaches Budget.
@MainActor
final class HostedSignIn {
    enum Step {
        case signIn, signUp, verifySignup, create, recover, verifyReset, reset, verifyEmail, authenticator
        var needsEmail: Bool { self == .signIn || self == .signUp || self == .recover }
        var needsCode: Bool { [.verifySignup, .verifyReset, .verifyEmail, .authenticator].contains(self) }
        var needsPassword: Bool { self == .signIn || self == .create || self == .reset }
    }

    enum Result {
        case next(Step)
        case session(Credential)
        case returnToLogin(String)
    }

    private let budget = BudgetServer.hosted.origin
    private let portal = BudgetServer.hostedAccountOrigin
    private let http: BudgetHTTP
    private let interrupted = BudgetFailure("Sign-in interrupted. Start again.")
    private let invalidCode = BudgetFailure("Check the code or request a new one.")
    private let invalidPassword = BudgetFailure(
        "Include upper and lowercase letters, a number and a symbol.")
    private var proof: MobileAuthorization?
    private typealias ProviderStart = (proof: MobileAuthorization, options: BudgetHTTP.Reply)
    private var googleStart: (created: ContinuousClock.Instant, task: Task<ProviderStart, Error>)?
    private var nonce = ""
    private var parameters: [String: String] = [:]
    private var email = ""
    private var verification = ""
    private var state: String { parameters["state"] ?? "" }
    private var loginCookie: String { "__Host-phooey_login=" + state }
    private var nonceCookie: String { "__Host-phooey_budget_nonce=" + nonce }

    init(http: BudgetHTTP) { self.http = http }

    func submit(_ step: Step, address: String, password: String = "", code: String = "", name: String = "") async throws
        -> Result
    {
        if step.needsEmail {
            let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
            guard value.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil,
                value.utf8.count <= 254
            else { throw BudgetFailure("Enter a valid email address.") }
            email = value
        }
        if step.needsPassword && password.isEmpty { throw BudgetFailure("Enter your password.") }
        if step.needsCode && code.range(of: "^[0-9]{6}$", options: .regularExpression) == nil { throw invalidCode }
        if (step == .create || step == .reset) && (password.count < 8 || password.utf8.count > 72) {
            throw BudgetFailure("Use at least 8 characters and at most 72 bytes.")
        }
        switch step {
        case .signIn:
            try await begin()
            let response = try await identity(
                "authorize-password",
                parameters.merging(["email": email, "password": password]) { _, new in new },
                error: BudgetFailure("Check your email and password."))
            return try await authorized(response)
        case .signUp:
            try await begin()
            let reply = try await signup(["action": "send"], error: BudgetFailure("Couldn’t send a code. Try again."))
            verification = reply["challenge"].string
            guard !verification.isEmpty else { throw interrupted }
            return .next(.verifySignup)
        case .verifySignup:
            let reply = try await signup(
                ["action": "verify", "challenge": verification, "mfaCode": code], error: invalidCode)
            if reply["signIn"].bool { return .returnToLogin("Account found. Sign in to continue.") }
            verification = reply["ticket"].string
            guard !verification.isEmpty else { throw interrupted }
            return .next(.create)
        case .create:
            let display = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (1...80).contains(display.utf16.count) else {
                throw BudgetFailure("Enter a name of up to 80 characters.")
            }
            let reply = try await signup(
                ["ticket": verification, "password": password, "displayName": display],
                error: invalidPassword)
            if reply["signIn"].bool { return .returnToLogin("Account found. Sign in to continue.") }
            return try await authorized(reply)
        case .recover:
            try await reset(
                "reset-password-code", ["locale": "en"], error: BudgetFailure("Couldn’t send a code. Try again."))
            return .next(.verifyReset)
        case .verifyReset:
            try await reset("verify-reset-password-code", ["code": code], error: invalidCode)
            verification = code
            return .next(.reset)
        case .reset:
            try await reset("reset-password", ["code": verification, "password": password], error: invalidPassword)
            return .returnToLogin("Password reset. Sign in again.")
        case .verifyEmail:
            let reply = try await identity(
                "process-email-mfa", ["code": verification, "mfaCode": code, "locale": "en", "org": ""],
                error: invalidCode)
            return try await authorized(reply)
        case .authenticator:
            guard allowsCode else { throw interrupted }
            let reply = try await http.request(
                portal + "/cloud/security/verify-code", method: "POST",
                body: try JSONEncoder().encode(["code": code]), cookie: "__Host-phooey_pending=" + verification)
            guard reply.status == 200, reply.json["next"].string == portal + "/cloud/budget" else {
                throw BudgetFailure("Try a new authenticator code or use your security key.")
            }
            return try await handoff(reply)
        }
    }

    func resendEmail() async throws {
        _ = try await identity(
            "send-email-mfa", ["code": verification, "locale": "en", "org": ""],
            error: BudgetFailure("Couldn’t send a code. Restart sign-in."))
    }

    private func reset(_ path: String, _ fields: [String: String], error: BudgetFailure) async throws {
        let reply = try await identity(path, fields.merging(["email": email]) { _, new in new }, error: error)
        guard reply["success"] == true else { throw error }
    }

    private func signup(_ fields: [String: String], error: BudgetFailure) async throws -> JSON {
        var values = parameters.merging(fields) { _, new in new }
        values["email"] = email
        return try await identity("authorize-account", values, error: error)
    }

    private func identity(_ path: String, _ fields: [String: String], error: BudgetFailure) async throws -> JSON {
        let response = try await http.request(
            portal + "/identity/v1/" + path, method: "POST",
            body: try JSONEncoder().encode(fields), cookie: state.isEmpty ? nil : loginCookie)
        if response.status == 429 { throw BudgetFailure("Too many attempts. Try again in a few minutes.") }
        if response.status == 410 { throw interrupted }
        guard response.status == 200, !response.json.isNull else { throw error }
        return response.json
    }

    /// Validate both the full origin/path and unique query fields before continuing.
    private func location(_ reply: BudgetHTTP.Reply, _ endpoint: String) throws -> [String: String] {
        guard reply.status == 303, let target = reply.http.value(forHTTPHeaderField: "Location"),
            target.hasPrefix(endpoint + "?"), !target.contains("#"),
            let items = URLComponents(string: target.replacingOccurrences(of: "+", with: "%20"))?.queryItems
        else { throw interrupted }
        var values = [String: String]()
        for item in items {
            guard let value = item.value, values[item.name] == nil else { throw interrupted }
            values[item.name] = value
        }
        return values
    }

    private func beginBudget() async throws {
        let proof = try MobileAuthorization()
        self.proof = proof
        let start = try await http.request(proof.url.absoluteString)
        let query = try location(start, portal + "/cloud/budget")
        guard let value = query["nonce"], value.count == 43,
            try start.cookie("__Host-phooey_budget_enter").value == "ios." + value
        else { throw interrupted }
        nonce = value
        let enter = try await http.request(portal + "/cloud/budget?nonce=" + nonce)
        guard enter.status == 303,
            enter.http.value(forHTTPHeaderField: "Location") == "/cloud/start?next=/cloud/budget",
            try enter.cookie("__Host-phooey_budget_nonce").value == nonce
        else { throw interrupted }
    }

    private func begin() async throws {
        try await beginBudget()
        let login = try await http.request(portal + "/cloud/start?next=/cloud/budget", cookie: nonceCookie)
        let fields = try location(login, portal + "/oauth2/v1/authorize")
        guard let state = fields["state"], state.count == 43,
            try login.cookie("__Host-phooey_login").value == state,
            fields["redirect_uri"] == portal + "/cloud/callback",
            let client = fields["client_id"], !client.isEmpty, fields["response_type"] == "code",
            let challenge = fields["code_challenge"], challenge.count == 43,
            fields["code_challenge_method"] == "S256", fields["scope"] == "openid profile"
        else { throw interrupted }
        parameters = [
            "state": state, "clientId": client, "responseType": "code", "redirectUri": portal + "/cloud/callback",
            "policy": "sign_in_or_sign_up", "codeChallenge": challenge, "codeChallengeMethod": "S256",
            "scope": "openid profile", "locale": "en", "org": "",
        ]
    }

    private func authorized(_ result: JSON) async throws -> Result {
        guard !state.isEmpty, result["state"].string == state,
            result["redirectUri"].string == portal + "/cloud/callback",
            !result["code"].string.isEmpty
        else { throw interrupted }
        if result["nextPage"] == "email_mfa" {
            verification = result["code"].string
            try await resendEmail()
            return .next(.verifyEmail)
        }
        guard result["nextPage"].isNull else {
            throw BudgetFailure("Use a security key to finish verification.")
        }
        var callback = URLComponents(string: portal + "/cloud/callback")!
        callback.queryItems = [.init(name: "state", value: state), .init(name: "code", value: result["code"].string)]
        guard let url = callback.url else { throw interrupted }
        let reply = try await http.request(
            url.absoluteString.replacingOccurrences(of: "+", with: "%2B"),
            cookie: loginCookie + "; " + nonceCookie)
        guard reply.status == 303 else { throw interrupted }
        return try await primaryResult(reply, next: reply.http.value(forHTTPHeaderField: "Location"))
    }

    typealias Authorize = @MainActor (BudgetProvider, JSON, Bool) async throws -> JSON
    private(set) var allowsCode = true
    private(set) var allowsKey = false

    // Only contact Phooey Account. Keep the one-use challenge in memory for
    // less than half its lifetime so the user has time to finish the prompt.
    func prepareGoogle(now: ContinuousClock.Instant = .now) {
        guard googleStart == nil else { return }
        googleStart = (now, Task { try await startProvider(.google) })
    }

    func discardGoogle() {
        googleStart?.task.cancel()
        googleStart = nil
    }

    private func startProvider(_ method: BudgetProvider) async throws -> ProviderStart {
        let proof = try MobileAuthorization()
        let payload = try JSONEncoder().encode(["challenge": proof.challenge, "state": proof.state])
        let reply = try await http.request(
            portal + "/cloud/security/budget/" + method.rawValue + "/options", method: "POST", body: payload)
        return (proof, reply)
    }

    private func providerStart(_ method: BudgetProvider) async throws -> ProviderStart {
        if method == .google, let pending = googleStart {
            googleStart = nil
            if pending.created.duration(to: .now) < .seconds(120) {
                let prepared = await withTaskCancellationHandler {
                    try? await pending.task.value
                } onCancel: { pending.task.cancel() }
                try Task.checkCancellation()
                if let prepared, prepared.options.status == 200 || prepared.options.status == 429 {
                    return prepared
                }
            } else {
                pending.task.cancel()
            }
        }
        return try await startProvider(method)
    }

    func provider(_ method: BudgetProvider, authorize: Authorize) async throws -> Result {
        if method == .passkey { try await begin() }
        let reply = try await credential(method, second: false, authorize: authorize)
        return try await primaryResult(reply, next: reply.json["next"].string)
    }

    func verifyKey(authorize: Authorize) async throws -> Result {
        guard allowsKey, !verification.isEmpty else { throw interrupted }
        let reply = try await credential(.passkey, second: true, authorize: authorize)
        guard reply.json["next"].string == portal + "/cloud/budget" else { throw interrupted }
        return try await handoff(reply)
    }

    private func credential(_ method: BudgetProvider, second: Bool, authorize: Authorize) async throws -> BudgetHTTP.Reply {
        let path = method == .passkey ? (second ? "second" : "login") : "budget/" + method.rawValue
        let url = portal + "/cloud/security/" + path
        let options: BudgetHTTP.Reply
        let cookie: String
        if method == .passkey {
            cookie = second ? "__Host-phooey_pending=" + verification : loginCookie
            options = try await http.request(url + "/options", method: "POST", body: Data("{}".utf8), cookie: cookie)
        } else {
            // Start Budget and request the provider nonce in a single round trip.
            let start = try await providerStart(method)
            proof = start.proof
            options = start.options
            if options.status == 200 {
                nonce = try options.cookie("__Host-phooey_budget_nonce").value
                guard nonce.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else {
                    throw interrupted
                }
            }
            cookie = nonceCookie
        }
        // Older gateways route unknown provider paths to the account settings login.
        if !second && (options.status == 401 || options.status == 404 || options.status == 503) {
            throw BudgetFailure("This sign-in method is temporarily unavailable. Try another method or try again later.")
        }
        guard options.status == 200 else { throw providerError(options) }
        let ceremony = try options.cookie("__Host-phooey_ceremony").value
        try Task.checkCancellation()
        let assertion = try await authorize(method, options.json, second)
        try Task.checkCancellation()
        let reply = try await http.request(
            url + "/finish", method: "POST", body: try assertion.encoded(),
            cookie: cookie + "; __Host-phooey_ceremony=" + ceremony)
        guard reply.status == 200 else { throw providerError(reply) }
        return reply
    }

    private func providerError(_ reply: BudgetHTTP.Reply) -> BudgetFailure {
        let message = reply.json["error"].string
        return BudgetFailure((1...180).contains(message.count) ? message : "Couldn’t sign in. Try another method.")
    }

    private func primaryResult(_ reply: BudgetHTTP.Reply, next: String?) async throws -> Result {
        if next == "/cloud/security/verify" {
            let factors = (reply.http.value(forHTTPHeaderField: "X-Phooey-Factors") ?? "code,key")
                .components(separatedBy: ",")
            allowsCode = factors.contains("code")
            allowsKey = factors.contains("key")
            guard allowsCode || allowsKey else { throw interrupted }
            verification = try reply.cookie("__Host-phooey_pending").value
            return .next(.authenticator)
        }
        guard next == portal + "/cloud/budget" else { throw interrupted }
        return try await handoff(reply)
    }

    private func handoff(_ reply: BudgetHTTP.Reply) async throws -> Result {
        // An independent Budget sign-in receives the scoped portal cookie,
        // not a Finance account session. Send exactly one back to Account;
        // neither portal session is ever stored in the app or sent to Budget.
        let names = ["__Host-phooey_session", "__Host-phooey_budget_portal"]
        let sessions = names.compactMap { name in
            (try? reply.cookie(name)).map { (name, $0.value) }
        }
        guard sessions.count == 1, let session = sessions.first else { throw interrupted }
        let grant = try await http.request(
            portal + "/cloud/budget",
            cookie: nonceCookie + "; " + session.0 + "=" + session.1)
        let query = try location(grant, budget + "/auth/accept")
        guard let ticket = query["ticket"], ticket.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
        else { throw interrupted }
        let result = try await http.request(
            budget + "/auth/accept?ticket=" + ticket,
            cookie: "__Host-phooey_budget_enter=ios." + nonce)
        let callback = try location(result, "phooeybudget://signin")
        guard let proof, callback["state"] == proof.state, let code = callback["code"] else { throw interrupted }
        return .session(try await proof.exchange(code, http: http))
    }
}
