import Foundation
import Security

struct Credential: Codable {
    let token: String
    let expires: Date
    var user = ""
    var household = ""
    // Existing build 2 sessions have no connection field and are always hosted.
    var connection: BudgetServer?
    var server: BudgetServer { connection ?? .hosted }
    var validToken: Bool {
        let pattern = server.isHosted ? "^[A-Za-z0-9_-]{43}$" : "^[0-9a-f]{64}$"
        return token.range(of: pattern, options: .regularExpression) != nil && expires > .now
    }
}

protocol CredentialStorage {
    func load() -> Credential?
    func save(_ value: Credential) throws
    func clear()
}

struct SessionVault: CredentialStorage {
    private let service: String
    init(service: String = "foo.phooey.budget.session") { self.service = service }

    private func key(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func read(_ account: String) -> Data? {
        var query = key(account)
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }
    private var active: String {
        read("active").flatMap { String(data: $0, encoding: .utf8) } ?? "hosted"
    }
    func load() -> Credential? {
        let account = active
        guard let bytes = read(account), let value = try? JSONDecoder().decode(Credential.self, from: bytes),
            value.server.namespace == account, value.validToken else { return nil }
        return value
    }
    func save(_ value: Credential) throws {
        let account = value.server.namespace
        let previous = active
        try write(JSONEncoder().encode(value), account: account)
        if previous != account {
            do {
                try write(Data(account.utf8), account: "active")
                SecItemDelete(key(previous) as CFDictionary)
            }
            catch {
                SecItemDelete(key(account) as CFDictionary)
                throw error
            }
        }
    }
    private func write(_ bytes: Data, account: String) throws {
        let key = key(account)
        let update: [String: Any] = [
            kSecValueData as String: bytes,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var result = SecItemUpdate(key as CFDictionary, update as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(key.merging(update, uniquingKeysWith: { _, v in v }) as CFDictionary, nil)
        }
        guard result == errSecSuccess else { throw BudgetFailure("Unlock this device to save your Budget session.") }
    }
    func clear() {
        SecItemDelete(key(active) as CFDictionary)
        SecItemDelete(key("active") as CFDictionary)
    }
}

struct ServiceError: LocalizedError {
    var status: Int
    var message: String
    var errorDescription: String? { message }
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
    func scoped(to server: BudgetServer) -> LocalLedger {
        if server.isHosted { return self }
        return LocalLedger(folder: folder.appending(path: server.namespace, directoryHint: .isDirectory))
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
