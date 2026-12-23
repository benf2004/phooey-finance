import Foundation
import Security

struct Credential: Codable {
    let token: String
    let expires: Date
    var user = ""
    var household = ""
}

protocol CredentialStorage {
    func load() -> Credential?
    func save(_ value: Credential) throws
    func clear()
}

struct SessionVault: CredentialStorage {
    private let key: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "foo.phooey.budget.session",
        kSecAttrAccount as String: "hosted",
    ]
    func load() -> Credential? {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let bytes = item as? Data else {
            return nil
        }
        return try? JSONDecoder().decode(Credential.self, from: bytes)
    }
    func save(_ value: Credential) throws {
        let update: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(value),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var result = SecItemUpdate(key as CFDictionary, update as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(key.merging(update, uniquingKeysWith: { _, v in v }) as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw BudgetFailure("Unlock this device to save your Budget session.") }
    }
    func clear() { SecItemDelete(key as CFDictionary) }
}

struct ServiceError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
}

private final class SameOrigin: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) { completionHandler(nil) }
}

enum Hosted {
    static let origin = "https://budget.phooey.foo"
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.timeoutIntervalForRequest = 25
        return URLSession(configuration: c, delegate: SameOrigin(), delegateQueue: nil)
    }()

    static func send(_ path: String, token: String, method: String, body: Data?) async throws -> JSON {
        guard path.hasPrefix("/api/"), let url = URL(string: origin + path),
            url.host == "budget.phooey.foo", !token.isEmpty
        else { throw BudgetFailure("Invalid Budget request.") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("__Host-phooey_session=" + token, forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        let (bytes, res) = try await session.data(for: request)
        let code = (res as? HTTPURLResponse)?.statusCode ?? 0
        let json = try? JSONDecoder().decode(JSON.self, from: bytes)
        guard (200..<300).contains(code) else {
            let reason = [json?["error"].string, json?["error"]["message"].string].compactMap { $0 }.first {
                !$0.isEmpty
            }
            throw ServiceError(status: code, message: reason ?? "Budget returned an error (\(code)). Try again.")
        }
        if code == 204 { return .null }
        guard let json else { throw BudgetFailure("Budget returned an unreadable response. Refresh and try again.") }
        return json
    }
}

struct QueuedEntry: Codable, Identifiable, Equatable {
    let id: String
    let entry: JSON
    let account: JSON
    let category: JSON
    let splitCategories: [JSON]?
    var submitted: Data?
    var warning: String?
    var possibleMatch: String?

    init(_ entry: JSON, in data: JSON, submitted: Data? = nil) {
        self.id = entry.id
        self.entry = entry
        self.account = data["accounts"].array.first { $0.id == entry["accountId"].string } ?? .null
        self.category = data["categories"].array.first { $0.id == entry["categoryId"].string } ?? .null
        let ids = Set(entry["splits"].array.map { $0["categoryId"].string })
        self.splitCategories = data["categories"].array.filter { ids.contains($0.id) }
        self.submitted = submitted
    }
    func check(_ ledger: JSON) -> (reason: String, match: String?)? {
        if ledger["transactions"].array.contains(where: { $0.id == entry.id }) {
            return ("A transaction already uses this identifier. Check the register.", nil)
        }
        guard let current = ledger["accounts"].array.first(where: { $0.id == account.id }),
            !current["archived"].bool, current == account
        else {
            return ("The account has changed or is no longer available.", nil)
        }
        let saved = (splitCategories ?? []) + (category.isNull ? [] : [category])
        if !saved.allSatisfy(ledger["categories"].array.contains) {
            return ("The category has changed. Review before saving.", nil)
        }
        let lower = shifted(entry["date"].string, by: -3)
        let upper = shifted(entry["date"].string, by: 3)
        if let match = ledger["transactions"].array.first(where: {
            $0["accountId"] == entry["accountId"] && $0["amount"] == entry["amount"] && $0["date"].string >= lower
                && $0["date"].string <= upper
                && ($0["type"] == entry["type"] || $0["transferOrigin"]["type"] == entry["type"])
        }) {
            return (
                "Possible duplicate. Compare with \(match["payee"].string) on \(dayLabel(match["date"].string)).",
                match.id
            )
        }
        return nil
    }
}

struct Snapshot: Codable {
    var session: JSON
    var household: JSON
    var ledger: JSON
    var entries: [QueuedEntry]
    var updated: Date
}

struct LocalLedger {
    let folder: URL
    init(folder: URL = URL.applicationSupportDirectory.appending(path: "HostedBudget", directoryHint: .isDirectory)) {
        self.folder = folder
    }
    private func file(_ user: String, _ house: String) -> URL {
        func key(_ value: String) -> String {
            Data(value.utf8).base64EncodedString().replacingOccurrences(of: "/", with: "_")
        }
        return folder.appendingPathComponent(key(user) + "." + key(house) + ".json")
    }
    func save(_ snapshot: Snapshot) throws {
        let manager = FileManager.default
        try manager.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var url = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        let data = try JSONEncoder().encode(snapshot)
        try data.write(
            to: file(snapshot.session["userId"].string, snapshot.household.id),
            options: [.atomic, .completeFileProtection])
    }
    func read(_ user: String, _ house: String) throws -> Snapshot? {
        let url = file(user, house)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let saved = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        guard saved.session["userId"].string == user, saved.household.id == house else {
            throw BudgetFailure("The saved budget belongs to another household.")
        }
        return saved
    }
    func prune(_ user: String, keeping ids: [String]) throws {
        let fm = FileManager.default
        guard fm.fileExists(atPath: folder.path) else { return }
        let prefix = file(user, "").lastPathComponent.dropLast(".json".count)
        let kept = Set(ids.map { file(user, $0).lastPathComponent })
        for url in try fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        where url.lastPathComponent.hasPrefix(prefix) && !kept.contains(url.lastPathComponent) {
            try fm.removeItem(at: url)
        }
    }
}
