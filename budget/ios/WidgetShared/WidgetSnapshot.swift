import Foundation
import WidgetKit

enum BudgetMetric: String, CaseIterable, Sendable {
    case spending, available, balances

    static let families: [WidgetFamily] = [.systemSmall, .systemMedium, .systemLarge]
    var kind: String { "foo.phooey.budget." + rawValue }
    var title: String {
        switch self {
        case .spending: "Spending"
        case .available: "Available budget"
        case .balances: "Cash balance"
        }
    }
    var symbol: String {
        switch self {
        case .spending: "chart.bar.fill"
        case .available: "chart.pie.fill"
        case .balances: "wallet.bifold.fill"
        }
    }
}

enum WidgetRoute: String, CaseIterable, Sendable {
    case spending, available, balances, settings
    var url: URL { URL(string: "phooeybudget://widget/" + rawValue)! }
    init?(url: URL) {
        guard let route = Self.allCases.first(where: { $0.url.absoluteString == url.absoluteString }) else { return nil }
        self = route
    }
}

// This is the entire shared payload. No account, household, user or server identifiers.
struct WidgetSnapshot: Codable, Equatable, Sendable {
    struct Totals: Codable, Equatable, Sendable {
        let currency: String
        let digits: Int
        let month: Int
        let spending: Int
        let income: Int
        let daily: [Int]
        let cash: Int?
        let worth: Int?
        let history: [Int]
        let budget: Limit?

        func money(_ value: Int) -> String {
            (Decimal(value) / pow(Decimal(10), digits)).formatted(.currency(code: currency))
        }

        var valid: Bool {
            guard currency.utf8.count == 3, currency.utf8.allSatisfy({ (65...90).contains($0) }),
                (0...4).contains(digits), (1...12).contains(month),
                (1...31).contains(daily.count), history.count <= 32 else { return false }
            let values = daily + history + [spending, income, cash, worth, budget?.remaining,
                budget?.spent, budget?.capacity].compactMap { $0 }
            return values.allSatisfy { $0.magnitude <= 9_007_199_254_740_991 }
                && daily.reduce(0, +) == spending && (history.isEmpty || history.last == cash)
        }
    }

    struct Limit: Codable, Equatable, Sendable {
        let remaining: Int
        let spent: Int
        let capacity: Int
    }

    var version = 1
    let updated: Date
    let expires: Date
    let offline: Bool
    let pending: Bool
    let totals: Totals? // nil means an authenticated household without accounts

    var valid: Bool {
        version == 1 && updated < expires && expires.timeIntervalSince(updated) <= 86_400
            && (totals?.valid ?? true)
    }

    enum State: Equatable {
        case setup, empty, expired, hidden
        case current(Totals, String?)
    }

    static func state(_ record: Self?, at now: Date, redacted: Bool) -> State {
        guard !redacted else { return .hidden }
        guard let record else { return .setup }
        guard record.valid, now >= record.updated, now < record.expires else { return .expired }
        guard let totals = record.totals else { return .empty }
        let label: String? = record.pending ? "Sync pending" : record.offline ? "Offline"
            : now.timeIntervalSince(record.updated) >= 10_800 ? "Last synced" : nil
        return .current(totals, label)
    }

    func changeDates(after now: Date) -> [Date] {
        guard valid, updated <= now, now < expires else { return [] }
        let stale = updated.addingTimeInterval(10_800)
        return stale > now && stale < expires && !pending && !offline ? [stale, expires] : [expires]
    }
}

struct WidgetFile: Sendable {
    let url: URL
    static var shared: Self? {
        guard let root = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: "group.foo.phooey.budget") else { return nil }
        return Self(url: root.appendingPathComponent("summary-v1.json"))
    }

    func read() -> WidgetSnapshot? {
        guard let bytes = try? Data(contentsOf: url), bytes.count <= 8192,
            let value = try? JSONDecoder().decode(WidgetSnapshot.self, from: bytes), value.valid else { return nil }
        return value
    }

    func replace(with value: WidgetSnapshot?) throws {
        guard let value else {
            do { try FileManager.default.removeItem(at: url) }
            catch let error as CocoaError where error.code == .fileNoSuchFile {}
            return
        }
        guard value.valid else { throw CocoaError(.fileWriteInvalidFileName) }
        let data = try JSONEncoder().encode(value)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
        var file = url
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try file.setResourceValues(flags)
    }
}
