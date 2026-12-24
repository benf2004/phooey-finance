import Security
import XCTest

@testable import PhooeyBudget

final class AuthenticationTests: XCTestCase {
    func testMobileAuthorizationUsesFreshProofs() throws {
        var states = Set<String>()
        var challenges = Set<String>()
        for _ in 0..<3 {
            let request = try MobileAuthorization()
            let url = try XCTUnwrap(URLComponents(url: request.url, resolvingAgainstBaseURL: false))
            XCTAssertEqual(url.scheme, "https")
            XCTAssertEqual(url.host, "budget.phooey.foo")
            XCTAssertEqual(url.path, "/auth/mobile/start")
            let items = try XCTUnwrap(url.queryItems)
            XCTAssertEqual(items.map(\.name).sorted(), ["challenge", "state"])
            XCTAssertEqual(items.first { $0.name == "state" }?.value, request.state)
            XCTAssertTrue(states.insert(request.state).inserted)
            let proof = try XCTUnwrap(items.first { $0.name == "challenge" }?.value)
            XCTAssertEqual(proof.count, 43)
            XCTAssertTrue(challenges.insert(proof).inserted)
        }
        XCTAssertEqual(states.count, 3)
        XCTAssertEqual(try MobileAuthorization().url.path, "/auth/mobile/start")
    }

    func testAppDoesNotBundleOrGenerateTestHouseholds() {
        XCTAssertNil(Bundle.main.url(forResource: "Household", withExtension: "json"))
        let engine = LedgerEngine()
        for name in ["sampleHousehold", "demo", "demoImport"] {
            XCTAssertThrowsError(try engine.call(name, [])) { error in
                XCTAssertEqual(error.localizedDescription, "Unknown Budget operation.")
            }
        }
    }

    @MainActor func testHostedInvitationRoutesRemainAvailableWithoutSigningUp() {
        let store = BudgetStore(monitor: nil)
        let token = String(repeating: "f", count: 64)
        store.receive("https://unrelated.example.test/#invite=" + token)
        XCTAssertNil(store.invitation)
        for prefix in ["phooeybudget://invite?invite=", "https://budget.phooey.foo/#invite="] {
            store.invitation = nil
            store.receive(prefix + token)
            XCTAssertEqual(store.invitation, token)
            XCTAssertFalse(store.authenticated)
        }
    }

    func testCanonicalHTTPSOriginAndSuiteMount() throws {
        let plain = try BudgetServer(address: "  HTTPS://House.Example.Test:443/ ")
        XCTAssertEqual(plain.base, "https://house.example.test")
        XCTAssertEqual(plain, try BudgetServer(address: "house.example.test"))
        let suite = try BudgetServer(address: "house.example.test:8787/budget/")
        XCTAssertEqual(suite.origin, "https://house.example.test:8787")
        XCTAssertEqual(suite.base, "https://house.example.test:8787/budget")
        XCTAssertNotEqual(plain.namespace, suite.namespace)
        for invalid in [
            "", "http://localhost:8787", "http://house.example.test", "https://user:pass@host.test",
            "https://a.test/budget#invite=hidden", "https://a.test/?token=private", "https://a.test/a",
            "https://a.test/../budget", "https://a.test%2Fevil", "https://a.test:0", "https://a.test:65536",
            "https://a.test:443@other.test", "https://a.test\\evil", "https://.test", "https://host.test.",
            "https://a.test//", "https://budget.phooey.foo", "https://budget.phooey.foo:443/budget",
        ] {
            XCTAssertThrowsError(try BudgetServer(address: invalid), invalid)
        }
    }

    func testBuildTwoSessionRemainsHostedAndExpiredCredentialsAreRejected() throws {
        let previous = try JSONEncoder().encode([
            "token": JSON.string(String(repeating: "a", count: 43)),
            "expires": .int(0), "user": "person", "household": "name",
        ])
        let old = try JSONDecoder().decode(Credential.self, from: previous)
        XCTAssertTrue(old.server.isHosted)
        XCTAssertFalse(old.validToken)
        let server = try BudgetServer(address: "house.example.test")
        let wrong = Credential(token: old.token, expires: .now.addingTimeInterval(90), connection: server)
        XCTAssertFalse(wrong.validToken)
    }

    func testKeychainSwitchesInstallationAndRemovesActiveSession() throws {
        let service = "foo.phooey.budget.tests." + newID()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        ]
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        if status == errSecMissingEntitlement {
            throw XCTSkip("This simulator build lacks a Keychain access entitlement.")
        }
        XCTAssertEqual(status, errSecItemNotFound)
        defer { SecItemDelete(query as CFDictionary) }
        let vault = SessionVault(service: service)
        let first = try BudgetServer(address: "house.example.test")
        let other = try BudgetServer(address: "other.example.test")
        for server in [first, other] {
            try vault.save(
                Credential(
                    token: String(repeating: "d", count: 64),
                    expires: Date().addingTimeInterval(60), user: "owner", household: "local", connection: server))
            XCTAssertEqual(vault.load()?.server, server)
        }
        vault.clear()
        XCTAssertNil(vault.load())
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, nil), errSecItemNotFound)
    }

    func testCookieRequirements() throws {
        let url = try XCTUnwrap(URL(string: "https://house.example.test/api/login"))
        for attributes in [
            "Secure; Path=/; SameSite=Lax; Max-Age=300",
            "HttpOnly; Path=/; SameSite=Lax; Max-Age=300",
            "Secure; HttpOnly; Path=/app; SameSite=Lax; Max-Age=300",
            "Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=300; Domain=house.example.test",
            "Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=0",
            "Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=999999",
            "Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=300; Max-Age=301",
        ] {
            let http = try XCTUnwrap(
                HTTPURLResponse(
                    url: url, statusCode: 200, httpVersion: nil,
                    headerFields: ["Set-Cookie": "__Host-budget=abc; \(attributes)"]))
            XCTAssertThrowsError(try BudgetHTTP.Reply(http: http, json: .null).cookie("__Host-budget"))
        }
        let cookie = "__Host-budget=abc; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400"
        let cleared = "__Host-previous=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"
        let combined = try XCTUnwrap(
            HTTPURLResponse(
                url: url, statusCode: 200, httpVersion: nil,
                headerFields: ["Set-Cookie": cookie + ", " + cleared]))
        XCTAssertEqual(try BudgetHTTP.Reply(http: combined, json: .null).cookie("__Host-budget").value, "abc")
        let duplicate = try XCTUnwrap(
            HTTPURLResponse(
                url: url, statusCode: 200, httpVersion: nil,
                headerFields: ["Set-Cookie": cookie + ", " + cookie]))
        XCTAssertThrowsError(try BudgetHTTP.Reply(http: duplicate, json: .null).cookie("__Host-budget"))
    }

    func testDiscoveryRejectsRedirectsOrUnexpectedAuthentication() async throws {
        let server = try BudgetServer(address: "house.example.test")
        for status in [200, 301, 307, 308] {
            var attempts = 0
            let client = BudgetHTTP { request in
                attempts += 1
                XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
                let response = try XCTUnwrap(
                    HTTPURLResponse(
                        url: XCTUnwrap(request.url), statusCode: status,
                        httpVersion: nil, headerFields: ["Location": "https://different.example.test/login"]))
                let json: JSON = ["hosted": .bool(status == 200), "loginUrl": ""]
                return (try json.encoded(), response)
            }
            do {
                _ = try await client.discover(server.base)
                XCTFail("Unexpected server accepted")
            } catch { XCTAssertTrue(error is BudgetFailure) }
            XCTAssertEqual(attempts, 1)
        }
    }

    #if DEBUG && targetEnvironment(simulator)
        @MainActor func testUnavailableProviderDoesNotAskForAnotherLogin() async throws {
            let backend = AuthenticationFixture()
            backend.unavailableProvider = true
            do {
                _ = try await HostedSignIn(http: backend.client).provider(.google) { _, _, _ in
                    XCTFail("No provider prompt without a challenge")
                    return [:]
                }
                XCTFail("Unexpected sign-in")
            } catch let failure as BudgetFailure {
                XCTAssertTrue(failure.message.contains("temporarily unavailable"))
            }
            XCTAssertEqual(backend.requests.last, "/cloud/security/budget/google/options")
        }

        func testPasskeyFailureHidesPlatformDiagnostics() {
            let error = NSError(domain: "Authorization", code: 1004, userInfo: [
                NSLocalizedDescriptionKey: "Unable to verify webcredentials association of BCU8ZR2922.foo.phooey.budget"
            ])
            let message = BudgetProvider.passkey.failureMessage(error)
            XCTAssertTrue(message.contains("Passkey"))
            XCTAssertFalse(message.contains("BCU8ZR2922"))
        }

        @MainActor func testNativeProvidersExchangeOnlyWithOriginalBudgetProof() async throws {
            for method in BudgetProvider.allCases {
                let backend = AuthenticationFixture()
                backend.requireCode = false
                backend.separateBudget = method == .google
                let client = HostedSignIn(http: backend.client)
                let result = try await client.provider(method) { provider, options, second in
                    XCTAssertEqual(method, provider)
                    if method != .passkey {
                        XCTAssertEqual(backend.requests, ["/cloud/security/budget/" + method.rawValue + "/options"])
                    }
                    XCTAssertFalse(second)
                    XCTAssertEqual(options["challenge"], "testChallenge")
                    return method == .passkey ? ["id": "testID"] : ["identityToken": "testToken"]
                }
                guard case .session(let credential) = result else { return XCTFail() }
                XCTAssertTrue(credential.validToken)
                XCTAssertEqual(backend.requests.contains("/cloud/start"), method == .passkey)
                XCTAssertEqual(backend.requests.last, "/auth/mobile/exchange")
            }
        }

        @MainActor func testGooglePreparationIsSingleUseAndExpires() async throws {
            for expired in [false, true] {
                let backend = AuthenticationFixture()
                backend.requireCode = false
                let ready = expectation(description: "Google challenge prepared")
                let client = HostedSignIn(http: BudgetHTTP { request in
                    let result = try await backend.client.fetch(request)
                    if backend.requests.count == 1 { ready.fulfill() }
                    return result
                })
                client.prepareGoogle(now: .now.advanced(by: .seconds(expired ? -121 : 0)))
                await fulfillment(of: [ready], timeout: 3)
                XCTAssertEqual(backend.requests, ["/cloud/security/budget/google/options"])
                client.prepareGoogle()
                for _ in 0..<2 {
                    let result = try await client.provider(.google) { _, _, _ in ["identityToken": "testToken"] }
                    guard case .session = result else { return XCTFail() }
                }
                let requests = backend.requests.filter { $0 == "/cloud/security/budget/google/options" }
                XCTAssertEqual(requests.count, expired ? 3 : 2)
            }
        }

        @MainActor func testSecurityKeyCompletesPendingSignIn() async throws {
            let backend = AuthenticationFixture()
            backend.factors = "key"
            let client = HostedSignIn(http: backend.client)
            let step = try await client.provider(.apple) { _, _, _ in ["identityToken": "testToken"] }
            guard case .next(.authenticator) = step else { return XCTFail() }
            XCTAssertFalse(client.allowsCode)
            XCTAssertTrue(client.allowsKey)
            XCTAssertFalse(backend.requests.contains("/auth/mobile/exchange"))
            let result = try await client.verifyKey { provider, _, second in
                XCTAssertEqual(provider, .passkey)
                XCTAssertTrue(second)
                return ["id": "testID"]
            }
            guard case .session = result else { return XCTFail() }
            XCTAssertEqual(backend.requests.filter { $0 == "/cloud/security/budget/apple/options" }.count, 1)
            XCTAssertFalse(backend.requests.contains("/auth/mobile/start"))
        }

        @MainActor func testCancelledPromptNeverFinishesOrOpensAnotherLogin() async throws {
            for method in BudgetProvider.allCases {
                let backend = AuthenticationFixture()
                let client = HostedSignIn(http: backend.client)
                do {
                    _ = try await client.provider(method) { _, _, _ in throw CancellationError() }
                    XCTFail()
                } catch is CancellationError {}
                XCTAssertTrue(backend.requests.last?.hasSuffix("/options") == true)
            }
        }

        @MainActor func testHostedPasswordAndSecondFactorRequireCorrectStateAndProof() async throws {
            let backend = AuthenticationFixture()
            let client = HostedSignIn(http: backend.client)
            do {
                _ = try await client.submit(.signIn, address: "rain@example.test", password: "wrong")
                XCTFail()
            } catch { XCTAssertTrue(error is BudgetFailure) }
            guard
                case .next(.authenticator) = try await client.submit(
                    .signIn, address: "rain@example.test", password: "Example9!")
            else { return XCTFail("Expected a second factor") }
            XCTAssertFalse(backend.requests.contains("/auth/mobile/exchange"))
            do {
                _ = try await client.submit(.authenticator, address: "", code: "000000")
                XCTFail()
            } catch { XCTAssertTrue(error is BudgetFailure) }
            guard case .session(let value) = try await client.submit(.authenticator, address: "", code: "012345")
            else { return XCTFail("Expected a completed session") }
            XCTAssertTrue(value.validToken && value.server.isHosted)
            XCTAssertEqual(backend.requests.last, "/auth/mobile/exchange")
        }

        @MainActor func testSeparateBudgetSignInUsesScopedPortalCookie() async throws {
            for secondFactor in [true, false] {
                let backend = AuthenticationFixture()
                backend.separateBudget = true
                backend.requireCode = secondFactor
                let client = HostedSignIn(http: backend.client)
                let first = try await client.submit(.signIn, address: "rain@example.test", password: "Example9!")
                let result: HostedSignIn.Result
                if secondFactor {
                    guard case .next(.authenticator) = first else { return XCTFail("Expected a second factor") }
                    result = try await client.submit(.authenticator, address: "", code: "012345")
                } else {
                    result = first
                }
                guard case .session(let value) = result else { return XCTFail("Expected a Budget-only session") }
                XCTAssertTrue(value.validToken)
                XCTAssertEqual(backend.requests.last, "/auth/mobile/exchange")
            }
        }

        @MainActor func testHostedWrongStateNeverExchanges() async throws {
            for initial in [true, false] {
                let backend = AuthenticationFixture()
                backend.requireCode = false
                backend.wrongState = initial
                backend.wrongCallback = !initial
                let client = HostedSignIn(http: backend.client)
                do {
                    _ = try await client.submit(.signIn, address: "rain@example.test", password: "Example9!")
                    XCTFail()
                } catch { XCTAssertTrue(error is BudgetFailure) }
                XCTAssertFalse(backend.requests.contains("/auth/mobile/exchange"))
                XCTAssertEqual(backend.requests.last, initial ? "/identity/v1/authorize-password" : "/auth/accept")
            }
        }

        @MainActor func testVerifyEmailSignupAndPasswordRecovery() async throws {
            let backend = AuthenticationFixture()
            backend.requireCode = false
            backend.verifyEmail = true
            let client = HostedSignIn(http: backend.client)
            let email = "rain@example.test"
            guard case .next(.verifyEmail) = try await client.submit(.signIn, address: email, password: "Example9!"),
                case .session = try await client.submit(.verifyEmail, address: email, code: "012345")
            else { return XCTFail() }
            backend.verifyEmail = false
            let signup = HostedSignIn(http: backend.client)
            guard case .next(.verifySignup) = try await signup.submit(.signUp, address: email),
                case .next(.create) = try await signup.submit(.verifySignup, address: email, code: "012345"),
                case .session = try await signup.submit(.create, address: email, password: "Example9!", name: "Rain")
            else { return XCTFail() }
            let recovery = HostedSignIn(http: backend.client)
            guard case .next(.verifyReset) = try await recovery.submit(.recover, address: email),
                case .next(.reset) = try await recovery.submit(.verifyReset, address: email, code: "012345"),
                case .returnToLogin = try await recovery.submit(.reset, address: email, password: "Example9!")
            else { return XCTFail() }
        }

        @MainActor func testSignOutAndSwitchIsolateSameUserAndHouseholdAcrossServers() async throws {
            let backend = AuthenticationFixture()
            let root = backend.folder
            defer {
                if FileManager.default.fileExists(atPath: root.folder.path) {
                    try? FileManager.default.removeItem(at: root.folder)
                }
            }
            let store = BudgetStore(local: root, vault: backend, monitor: nil, http: backend.client)
            await store.start()
            let suite = try await backend.client.discover("house.example.test/budget")
            let standalone = try await backend.client.discover("other.example.test")
            let sameOrigin = try await backend.client.discover("house.example.test")
            XCTAssertNotEqual(suite.namespace, sameOrigin.namespace)
            do {
                _ = try await backend.client.connect(suite, key: "wrong")
                XCTFail()
            } catch { XCTAssertTrue(error is BudgetFailure) }
            let key = try await backend.client.connect(suite, key: "exampleonly")
            store.receive(String(repeating: "a", count: 64))
            try await store.signIn(key)
            XCTAssertNil(store.invitation)
            XCTAssertNil(store.error)
            XCTAssertFalse(store.data.isNull)
            XCTAssertEqual(backend.load()?.server, suite)
            let scoped = root.scoped(to: suite)
            let snapshot = try XCTUnwrap(scoped.read("owner", "local"))
            XCTAssertNil(try root.read("owner", "local"))
            XCTAssertNil(try root.scoped(to: standalone).read("owner", "local"))
            XCTAssertNil(try root.scoped(to: sameOrigin).read("owner", "local"))
            var pending = snapshot
            pending.entries = [QueuedEntry(["id": "private"], in: snapshot.ledger)]
            try root.scoped(to: standalone).save(pending)
            let oldScope = store.scope
            await store.signOut()
            XCTAssertNil(backend.load())
            XCTAssertEqual(backend.requests.last, "/budget/api/logout")
            XCTAssertNil(try scoped.read("owner", "local"))
            XCTAssertEqual(try root.scoped(to: standalone).read("owner", "local")?.entries.count, 1)
            try await store.signIn(backend.client.connect(standalone, key: "exampleonly"))
            XCTAssertNotEqual(store.scope, oldScope)
            XCTAssertEqual(store.entries.first?.id, "private")
            await store.signOut()
            XCTAssertEqual(backend.requests.last, "/api/logout")
        }

        @MainActor func testCancelledDiscoveryAndRedirectedLoginDoNotIssueSessions() async throws {
            let server = try BudgetServer(address: "house.example.test")
            let captured = BudgetHTTP { request in
                XCTAssertEqual(request.url?.absoluteString, server.base + "/api/login")
                let http = try XCTUnwrap(
                    HTTPURLResponse(
                        url: XCTUnwrap(request.url), statusCode: 307,
                        httpVersion: nil, headerFields: ["Location": "https://other.example.test/api/login"]))
                return (Data(), http)
            }
            do {
                _ = try await captured.connect(server, key: "exampleonly")
                XCTFail()
            } catch { XCTAssertTrue(error is BudgetFailure) }
            let stalled = BudgetHTTP { _ in
                try await Task.sleep(for: .seconds(10))
                throw URLError(.timedOut)
            }
            let attempt = Task { try await stalled.discover(server.base) }
            attempt.cancel()
            do {
                _ = try await attempt.value
                XCTFail()
            } catch { XCTAssertTrue(error is CancellationError) }
        }

        @MainActor func testSelfHostDoesNotPersistChangedUser() async throws {
            let backend = AuthenticationFixture()
            let store = BudgetStore(local: backend.folder, vault: backend, monitor: nil, http: backend.client)
            let server = try await backend.client.discover("house.example.test")
            let key = try await backend.client.connect(server, key: "exampleonly")
            backend.wrongSession = true
            do {
                try await store.signIn(key)
                XCTFail()
            } catch { XCTAssertTrue(error is BudgetFailure) }
            XCTAssertNil(backend.load())
            XCTAssertFalse(store.authenticated)
        }
    #endif
}
