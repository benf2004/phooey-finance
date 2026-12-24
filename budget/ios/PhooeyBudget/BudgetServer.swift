import CryptoKit
import Foundation
import Network

/// A connection is an HTTPS origin and, for the combined suite, a fixed mount point.
/// No endpoint is taken from an API response or a pasted invitation.
struct BudgetServer: Equatable, Sendable, Codable {
    let origin: String
    let mount: String
    var base: String { origin + mount }
    var isHosted: Bool { self == .hosted }
    static let hosted = BudgetServer(origin: "https://budget.phooey.foo", mount: "")
    static let hostedAccountOrigin = "https://account.phooey.foo"
    var cookieName: String { isHosted ? "__Host-phooey_session" : "__Host-budget" }
    // Computed once. The preference key for each formatted amount uses this value.
    let namespace: String

    private init(origin: String, mount: String) {
        self.origin = origin
        self.mount = mount
        namespace = origin == "https://budget.phooey.foo" ? "hosted"
            : SHA256.hash(data: Data((origin + mount).utf8)).map { String(format: "%02x", $0) }.joined()
    }

    init(address: String) throws {
        let invalid = BudgetFailure("Enter an HTTPS address. Include /budget for the suite.")
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = text.contains("://") ? text : "https://" + text
        guard input.utf8.count < 300,
            input.range(
                of: #"^https://[a-z0-9.\-\[\]:]+(/budget)?/?$"#, options: [.regularExpression, .caseInsensitive])
                != nil,
            let parts = URLComponents(string: input, encodingInvalidCharacters: false),
            let raw = parts.host?.lowercased(), parts.user == nil, parts.password == nil,
            ["", "/", "/budget", "/budget/"].contains(parts.path),
            let authority = input.dropFirst(8).split(separator: "/").first,
            (authority.count == raw.count || parts.port != nil), (1...65535).contains(parts.port ?? 443)
        else { throw invalid }
        let hostname: String
        if raw.hasPrefix("["), raw.hasSuffix("]") {
            guard let address = IPv6Address(String(raw.dropFirst().dropLast())) else { throw invalid }
            hostname = "[\(address)]"
        } else {
            let labels = raw.components(separatedBy: ".")
            guard raw.count <= 253,
                labels.allSatisfy({
                    (1...63).contains($0.count) && !$0.hasPrefix("-") && !$0.hasSuffix("-")
                })
            else { throw invalid }
            if let ip = IPv4Address(raw) {
                hostname = "\(ip)"
            } else {
                guard let last = labels.last, last.contains(where: \.isLetter),
                    !last.hasPrefix("0x"), !raw.contains(":")
                else { throw invalid }
                hostname = raw
            }
        }
        let port = parts.port.flatMap { $0 == 443 ? nil : ":\($0)" } ?? ""
        let canonical = "https://" + hostname + port
        guard canonical != Self.hosted.origin else {
            throw BudgetFailure("Sign in to Phooey on the welcome screen.")
        }
        self.init(origin: canonical, mount: parts.path.hasPrefix("/budget") ? "/budget" : "")
    }

    init(from decoder: Decoder) throws {
        let address = try decoder.singleValueContainer().decode(String.self)
        self = address == Self.hosted.base ? .hosted : try Self(address: address)
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        try value.encode(base)
    }
}

private final class DirectRequest: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
    ) { completionHandler(nil) }
}

/// One transport for sign-in, session refresh, logout and ledger operations.
/// Cookies are explicitly selected per request, never shared with Safari or another server.
struct BudgetHTTP {
    typealias Fetch = (URLRequest) async throws -> (Data, URLResponse)
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieStorage = nil
        c.urlCredentialStorage = nil
        c.urlCache = nil
        c.timeoutIntervalForRequest = 25
        return URLSession(configuration: c, delegate: DirectRequest(), delegateQueue: nil)
    }()
    static let live = Self { try await session.data(for: $0) }
    let fetch: Fetch

    struct Reply {
        let http: HTTPURLResponse
        let json: JSON
        var status: Int { http.statusCode }

        // Both workers issue host-only cookies with Max-Age and no Expires attribute.
        // Multiple Set-Cookie fields can arrive in a single comma-separated header.
        func cookie(_ name: String) throws -> (value: String, expires: Date) {
            let parts = (http.value(forHTTPHeaderField: "Set-Cookie") ?? "").split(separator: ",")
                .map { $0.trimmingCharacters(in: .whitespaces) }.filter { $0.hasPrefix(name + "=") }
            let invalid = BudgetFailure("Couldn’t verify this session. Sign in again.")
            guard parts.count == 1, let raw = parts.first, http.url?.scheme == "https" else { throw invalid }
            // Foundation can translate Max-Age into an absolute expiry and omit
            // the original attribute. Validate the worker's wire format directly.
            let fields = raw.components(separatedBy: ";")
            let value = String(fields[0].dropFirst(name.count + 1))
            let attributes = fields.dropFirst().map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
            guard name.hasPrefix("__Host-"),
                value.range(of: #"^[A-Za-z0-9._-]+\z"#, options: .regularExpression) != nil,
                attributes.count == 5, attributes.contains("secure"), attributes.contains("httponly"),
                attributes.contains("path=/"), attributes.contains("samesite=lax"),
                let age = attributes.first(where: { $0.hasPrefix("max-age=") }),
                let seconds = Int(age.dropFirst("max-age=".count)), (1...86400).contains(seconds)
            else { throw invalid }
            // There can be no Domain attribute. The response URL has already
            // been checked against the exact request URL before reaching here.
            return (value, Date().addingTimeInterval(TimeInterval(seconds)))
        }
    }

    func request(
        _ address: String, method: String = "GET", body: Data? = nil, cookie: String? = nil
    ) async throws -> Reply {
        try Task.checkCancellation()
        guard let url = URL(string: address), url.scheme == "https", let host = url.host,
            url.user == nil, url.password == nil, url.fragment == nil
        else { throw BudgetFailure("Invalid Budget request.") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("https://" + host + (url.port.map { ":\($0)" } ?? ""), forHTTPHeaderField: "Origin")
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (bytes, response) = try await fetch(request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.url == url else {
            throw BudgetFailure("Couldn’t verify the server address.")
        }
        let json = try? JSONDecoder().decode(JSON.self, from: bytes)
        return Reply(http: http, json: json ?? .null)
    }

    func send(_ path: String, credential: Credential, method: String, body: Data?) async throws -> JSON {
        let server = credential.server
        guard path.hasPrefix("/api/"), !path.contains("\\"), !path.contains("#"),
            !path.split(separator: "/").contains(".."), credential.validToken
        else { throw BudgetFailure("Invalid Budget request.") }
        let reply = try await request(
            server.base + path, method: method, body: body, cookie: server.cookieName + "=" + credential.token)
        guard (200..<300).contains(reply.status) else {
            let reason = [reply.json["error"].string, reply.json["error"]["message"].string].first { !$0.isEmpty }
            throw ServiceError(
                status: reply.status, message: reason ?? "Budget returned an error (\(reply.status)). Try again.")
        }
        if reply.status == 204 { return .null }
        guard !reply.json.isNull else {
            throw BudgetFailure("Couldn’t read the response. Refresh to retry.")
        }
        return reply.json
    }

    func discover(_ address: String) async throws -> BudgetServer {
        let server = try BudgetServer(address: address)
        let reply = try await request(server.base + "/api/bootstrap")
        guard reply.status == 200, reply.json["hosted"] == false, reply.json["loginUrl"] == "" else {
            throw BudgetFailure("Self-hosted Budget not found. Check the address.")
        }
        return server
    }

    func connect(_ server: BudgetServer, key: String) async throws -> Credential {
        guard !server.isHosted, !key.isEmpty, key.utf16.count <= 512 else {
            throw BudgetFailure("Enter an owner or member key.")
        }
        let reply = try await request(
            server.base + "/api/login", method: "POST", body: try JSONEncoder().encode(["key": key]))
        if reply.status == 429 { throw BudgetFailure("Try again in a few minutes.") }
        if reply.status == 401 { throw BudgetFailure("Check your access key.") }
        guard reply.status == 200, reply.json["hosted"] == false, !reply.json["userId"].string.isEmpty,
            reply.json["households"].array.map(\.id) == ["local"]
        else { throw BudgetFailure("Couldn’t verify Budget. Check the server address.") }
        let cookie = try reply.cookie(server.cookieName)
        let key = Credential(
            token: cookie.value, expires: cookie.expires, user: reply.json["userId"].string,
            household: "local", connection: server)
        guard key.validToken else { throw BudgetFailure("The server returned an invalid Budget session.") }
        return key
    }
}
