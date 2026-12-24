#if targetEnvironment(simulator)
    #if !BUDGET_UI_TESTS
        @testable import PhooeyBudget
    #endif
    import CryptoKit
    import Foundation

    /// Scripted counterpart for the simulator's sign-in UI tests. No route can fall
    /// through to networking. No Keychain or production cache is read or written.
    final class AuthenticationFixture: CredentialStorage {
        private var ledger: JSON?
        private var retryFirstLoad = false
        @MainActor static func makeStore() -> BudgetStore {
            let service = AuthenticationFixture()
            service.retryFirstLoad = ProcessInfo.processInfo.arguments.contains("-retryFirstLoad")
            if !ProcessInfo.processInfo.arguments.contains("-signedOut") {
                service.saved = Credential(
                    token: String(repeating: "b", count: 43),
                    expires: .now.addingTimeInterval(3600), user: "owner", household: "local")
            }
            let widgets = WidgetPublisher(
                file: WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
                preferences: UserDefaults(suiteName: UUID().uuidString)!, reload: {})
            return BudgetStore(local: service.folder, vault: service, monitor: nil, http: service.client,
                widgets: widgets)
        }
        private var saved: Credential?
        func load() -> Credential? { saved }
        func save(_ value: Credential) throws { saved = value }
        func clear() { saved = nil }

        let folder = LocalLedger(folder: URL.temporaryDirectory.appending(path: newID()))
        var client: BudgetHTTP { BudgetHTTP(fetch: respond) }
        var requests: [String] = []
        var wrongState = false
        var wrongCallback = false
        var requireCode = true
        var unavailableProvider = false
        var factors: String?
        var verifyEmail = false
        var wrongSession = false
        var separateBudget = false
        private var mobileState = ""
        private var challenge = ""

        private func respond(_ request: URLRequest) async throws -> (Data, URLResponse) {
            guard let url = request.url else { throw URLError(.badURL) }
            let budget = "https://budget.phooey.foo"
            let portal = "https://account.phooey.foo"
            let local = url.host == "other.example.test" ? "https://other.example.test" : "https://house.example.test"
            let origin = request.value(forHTTPHeaderField: "Origin") ?? ""
            let cookie = request.value(forHTTPHeaderField: "Cookie") ?? ""
            let body: JSON = try request.httpBody.map { try JSONDecoder().decode(JSON.self, from: $0) } ?? .null
            let params = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func param(_ name: String) -> String { params.first { $0.name == name }?.value ?? "" }
            let path = url.path
            requests.append(path)
            let nonce = String(repeating: "n", count: 43)
            let state = String(repeating: "s", count: 43)
            let ticket = String(repeating: "t", count: 43)
            let token = String(repeating: "b", count: 43)
            let key = String(repeating: "a", count: 64)
            let hosted = origin == budget
            let identity: JSON = [
                "hosted": .bool(hosted), "userId": wrongSession && path.hasSuffix("/session") ? "changed" : "owner",
                "name": "Test household", "households": [["id": "local", "role": "editor", "name": "Test household"]],
            ]
            let portalCookie = (separateBudget ? "__Host-phooey_budget_portal=" : "__Host-phooey_session=") + String(repeating: "p", count: 43)
            func response(_ json: JSON = .null, status: Int = 200, to: String? = nil, set: String? = nil) throws -> (
                Data, URLResponse
            ) {
                var headers = [String: String]()
                if let factors { headers["X-Phooey-Factors"] = factors }
                if let set { headers["Set-Cookie"] = set + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600" }
                if let to { headers["Location"] = to }
                let http = HTTPURLResponse(
                    url: url, statusCode: to == nil ? status : 303, httpVersion: nil, headerFields: headers)!
                return (try json.encoded(), http)
            }
            guard url.absoluteString.hasPrefix(origin + "/"), [budget, portal, local].contains(origin),
                request.httpMethod == (body.isNull && !path.hasSuffix("/logout") ? "GET" : "POST"),
                body["password"].isNull || origin == portal, body["key"].isNull || origin == local
            else { throw URLError(.badURL) }
            let approved: JSON = [
                "code": "fictionalIdentityCode", "state": .string(wrongState ? "bad" : state),
                "redirectUri": .string(portal + "/cloud/callback"),
            ]
            let routes = ["login", "second", "budget/apple", "budget/google"]
            if origin == portal, let route = routes.first(where: { path.hasPrefix("/cloud/security/" + $0 + "/") }) {
                let base = route == "login" ? "__Host-phooey_login=" + state
                    : (route == "second" ? "__Host-phooey_pending=" + ticket : "__Host-phooey_budget_nonce=" + nonce)
                let ceremony = "__Host-phooey_ceremony=" + key
                if path.hasSuffix("/options") {
                    if unavailableProvider { return try response(["error": "Sign in again."], status: 401) }
                    if route.hasPrefix("budget/") {
                        mobileState = body["state"].string
                        challenge = body["challenge"].string
                        guard cookie.isEmpty, mobileState.count == 43, challenge.count == 43,
                            body.object.count == 2 else { throw URLError(.badURL) }
                        return try response(["challenge": "testChallenge"],
                            set: ceremony + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300, " + base)
                    }
                    guard cookie == base, body == [:] else { throw URLError(.badURL) }
                    return try response(["challenge": "testChallenge"], set: ceremony)
                }
                guard path.hasSuffix("/finish"), cookie == base + "; " + ceremony,
                    body == (route.hasPrefix("budget/") ? ["identityToken": "testToken"] : ["id": "testID"])
                else { throw URLError(.badURL) }
                if requireCode && route != "second" {
                    return try response(["next": "/cloud/security/verify"], set: "__Host-phooey_pending=" + ticket)
                }
                return try response(["next": .string(portal + "/cloud/budget")], set: portalCookie)
            }
            switch (origin, path) {
            case (budget, "/auth/mobile/start"):
                mobileState = param("state")
                challenge = param("challenge")
                guard cookie.isEmpty, mobileState.count == 43, challenge.count == 43 else { throw URLError(.badURL) }
                return try response(
                    to: portal + "/cloud/budget?nonce=" + nonce, set: "__Host-phooey_budget_enter=ios." + nonce)
            case (portal, "/cloud/budget"):
                if param("nonce") == nonce && cookie.isEmpty {
                    return try response(
                        to: "/cloud/start?next=/cloud/budget", set: "__Host-phooey_budget_nonce=" + nonce)
                }
                guard cookie == "__Host-phooey_budget_nonce=" + nonce + "; " + portalCookie else {
                    throw URLError(.badURL)
                }
                return try response(to: budget + "/auth/accept?ticket=" + ticket)
            case (portal, "/cloud/start"):
                guard cookie == "__Host-phooey_budget_nonce=" + nonce else { throw URLError(.badURL) }
                return try response(
                    to: portal
                        + "/oauth2/v1/authorize?response_type=code&scope=openid+profile&client_id=test&redirect_uri=https%3A%2F%2Faccount.phooey.foo%2Fcloud%2Fcallback&state="
                        + state + "&code_challenge=" + nonce + "&code_challenge_method=S256",
                    set: "__Host-phooey_login=" + state)
            case (portal, "/identity/v1/authorize-password"), (portal, "/identity/v1/authorize-account"):
                guard body["email"] == "rain@example.test", body["state"].string == state,
                    body["codeChallenge"].string == nonce, body["codeChallengeMethod"] == "S256",
                    cookie == "__Host-phooey_login=" + state
                else { return try response(status: 403) }
                if body["action"] == "send" { return try response(["challenge": "signup"]) }
                if body["action"] == "verify" {
                    guard body["challenge"] == "signup", body["mfaCode"] == "012345" else {
                        return try response(status: 403)
                    }
                    return try response(["ticket": "verified"])
                }
                guard body["password"] == "Example9!" else { return try response(status: 403) }
                if verifyEmail {
                    var extra = approved
                    extra["nextPage"] = "email_mfa"
                    return try response(extra)
                }
                return try response(approved)
            case (portal, "/identity/v1/send-email-mfa"), (portal, "/identity/v1/reset-password-code"):
                return try response(["success": true])
            case (portal, "/identity/v1/process-email-mfa"):
                guard body["mfaCode"] == "012345" else { return try response(status: 403) }
                return try response(approved)
            case (portal, "/identity/v1/verify-reset-password-code"), (portal, "/identity/v1/reset-password"):
                guard body["code"] == "012345" else { return try response(status: 403) }
                return try response(["success": true])
            case (portal, "/cloud/callback"):
                guard param("state") == state, param("code") == "fictionalIdentityCode",
                    cookie.contains("__Host-phooey_login=" + state)
                else { throw URLError(.badURL) }
                if requireCode {
                    return try response(to: "/cloud/security/verify", set: "__Host-phooey_pending=" + ticket)
                }
                return try response(to: portal + "/cloud/budget", set: portalCookie)
            case (portal, "/cloud/security/verify-code"):
                guard body["code"] == "012345", cookie == "__Host-phooey_pending=" + ticket else {
                    return try response(status: 403)
                }
                return try response(["next": .string(portal + "/cloud/budget")], set: portalCookie)
            case (budget, "/auth/accept"):
                guard param("ticket") == ticket, cookie == "__Host-phooey_budget_enter=ios." + nonce else {
                    throw URLError(.badURL)
                }
                return try response(
                    to: "phooeybudget://signin?code=" + ticket + "&state=" + (wrongCallback ? "invalid" : mobileState))
            case (budget, "/auth/mobile/exchange"):
                let actual = Data(SHA256.hash(data: Data(body["verifier"].string.utf8))).base64EncodedString()
                    .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                    .replacingOccurrences(of: "=", with: "")
                guard actual == challenge, body["code"].string == ticket, cookie.isEmpty else {
                    throw URLError(.badURL)
                }
                challenge = ""
                return try response(
                    ["expires": .int(Int(Date().timeIntervalSince1970) + 600)], set: "__Host-phooey_session=" + token)
            case (local, "/budget/api/bootstrap"), (local, "/api/bootstrap"):
                guard cookie.isEmpty else { throw URLError(.badURL) }
                return try response(["hosted": false, "loginUrl": ""])
            case (local, "/budget/api/login"), (local, "/api/login"):
                guard cookie.isEmpty, body["key"] == "exampleonly" else { return try response(status: 401) }
                return try response(identity, set: "__Host-budget=" + key)
            default:
                let expected = hosted ? "__Host-phooey_session=" + token : "__Host-budget=" + key
                guard cookie == expected else { return try response(status: 401) }
                if path.hasSuffix("/api/session") { return try response(identity) }
                if path.hasSuffix("/api/logout") { return try response(["ok": true]) }
                if path.hasSuffix("/api/households/local/data") {
                    if retryFirstLoad {
                        retryFirstLoad = false
                        try await Task.sleep(for: .seconds(3))
                        throw URLError(.notConnectedToInternet)
                    }
                    if ledger == nil {
                        ledger = ProcessInfo.processInfo.arguments.contains("-emptyLedger")
                            ? try LedgerEngine().call("initial", []) : try TestHousehold.load(includeTransfers: true)
                        if ProcessInfo.processInfo.arguments.contains("-scheduledEntry"), var data = ledger {
                            var bill = data["bills"][0]
                            bill.remove("repeat")
                            data["bills"] = .array([bill])
                            data["transactions"] = .array(data["transactions"].array.map { item in
                                guard item.id == "recent0" else { return item }
                                var row = item
                                row["occurrence"] = .string(bill.id + ":" + bill["due"].string)
                                return row
                            })
                            ledger = data
                        }
                    }
                    return try response(ledger!)
                }
                if path.hasSuffix("/api/households/local/actions"), let data = ledger {
                    guard body["revision"] == data["revision"] else { return try response(status: 409) }
                    let day = JSON.string(householdDay(data))
                    let next = try LedgerEngine().call("preview", [data, body["action"], day, day])["data"]
                    ledger = next
                    return try response(next)
                }
                throw URLError(.unsupportedURL)
            }
        }
    }
#endif
