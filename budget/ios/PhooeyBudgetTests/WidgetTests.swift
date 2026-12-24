import SwiftUI
import WidgetKit
import XCTest
@testable import PhooeyBudget

final class WidgetTests: XCTestCase {
    private let now = Date(timeIntervalSinceReferenceDate: 780_000_000)

    private func record() -> WidgetSnapshot {
        let totals = WidgetSnapshot.Totals(currency: "USD", digits: 2, month: 8, spending: 460, income: 1020,
            daily: [500, -40], cash: 1080, worth: nil, history: [540, 1080],
            budget: .init(remaining: -60, spent: 460, capacity: 400))
        return WidgetSnapshot(updated: now, expires: now.addingTimeInterval(18000), offline: false,
            pending: false, totals: totals)
    }

    #if targetEnvironment(simulator)
    func testSimulatorAppGroup() throws {
        let shared = try XCTUnwrap(WidgetFile.shared)
        // Use a unique test file. Never touch the live widget payload.
        let probe = WidgetFile(url: shared.url.deletingLastPathComponent().appendingPathComponent(UUID().uuidString))
        defer { try? probe.replace(with: nil) }
        try probe.replace(with: record())
        XCTAssertEqual(probe.read(), record())
        XCTAssertEqual(try probe.url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }
    #endif

    func testFileAndCorruption() throws {
        let file = WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        defer { try? file.replace(with: nil) }
        let value = record()
        try file.replace(with: value)
        XCTAssertEqual(file.read(), value)
        let data = try Data(contentsOf: file.url)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["version", "offline", "pending", "totals", "updated", "expires"])
        let totals = try XCTUnwrap(object["totals"] as? [String: Any])
        XCTAssertEqual(Set(totals.keys), ["currency", "digits", "month", "spending", "income", "daily",
            "cash", "history", "budget"])
        let text = String(decoding: data, as: UTF8.self)
        for invalid in [text.replacingOccurrences(of: "[500,-40]", with: "[100,40]"),
                        text.replacingOccurrences(of: "USD", with: "abc"), "{}", "{"] {
            try Data(invalid.utf8).write(to: file.url)
            XCTAssertNil(file.read())
        }
        var invalid = value
        invalid.version += 1
        XCTAssertThrowsError(try file.replace(with: invalid))
        try file.replace(with: nil)
        XCTAssertNil(file.read())
    }

    func testPrivacyAndTimeline() throws {
        let value = record()
        let totals = try XCTUnwrap(value.totals)
        XCTAssertEqual(WidgetSnapshot.state(value, at: now, redacted: true), .hidden)
        XCTAssertEqual(WidgetSnapshot.state(nil, at: now, redacted: false), .setup)
        XCTAssertEqual(WidgetSnapshot.state(value, at: now.addingTimeInterval(-1), redacted: false), .expired)
        let stale = now.addingTimeInterval(10800)
        XCTAssertEqual(value.changeDates(after: now), [stale, value.expires])
        XCTAssertEqual(WidgetSnapshot.state(value, at: now, redacted: false), .current(totals, nil))
        XCTAssertEqual(WidgetSnapshot.state(value, at: stale, redacted: false), .current(totals, "Last synced"))
        XCTAssertEqual(WidgetSnapshot.state(value, at: value.expires, redacted: false), .expired)
        XCTAssertTrue(value.changeDates(after: value.expires).isEmpty)
        let empty = WidgetSnapshot(updated: now, expires: stale, offline: false, pending: false, totals: nil)
        XCTAssertEqual(WidgetSnapshot.state(empty, at: now, redacted: false), .empty)
        for pending in [false, true] {
            let local = WidgetSnapshot(updated: now, expires: stale, offline: true, pending: pending, totals: totals)
            XCTAssertEqual(WidgetSnapshot.state(local, at: now, redacted: false),
                .current(totals, pending ? "Sync pending" : "Offline"))
            XCTAssertEqual(local.changeDates(after: now), [stale])
        }
    }

    func testFamiliesAndLinks() {
        XCTAssertEqual(BudgetMetric.families, [.systemSmall, .systemMedium, .systemLarge])
        XCTAssertEqual(Set(BudgetMetric.allCases.map(\.kind)).count, 3)
        for route in WidgetRoute.allCases { XCTAssertEqual(WidgetRoute(url: route.url), route) }
        for string in ["https://widget/available", "phooeybudget://widget/accounts",
            "phooeybudget://widget/balances?user=other", "phooeybudget://widget/spending#add",
            "phooeybudget://invite", "phooeybudget://attacker@widget/settings"] {
            XCTAssertNil(WidgetRoute(url: URL(string: string)!))
        }
    }

    @MainActor func testMonthAndCurrentPlan() throws {
        var data = try TestHousehold.load(includeTransfers: true)
        let today = householdDay(data)
        let engine = LedgerEngine()
        let end = JSON.string(today)
        let window: JSON = ["start": .string(String(today.prefix(7)) + "-01"), "end": end]
        let current = try engine.call("calculate", [data, end, window])
        let actual = try engine.call("widgetTotals", [data, end])
        let value = try JSONDecoder().decode(WidgetSnapshot.Totals.self, from: actual.encoded())
        XCTAssertTrue(value.valid)
        XCTAssertEqual(value.spending, current["report"]["expenses"].int)
        XCTAssertEqual(value.budget?.remaining, current["planned"]["remaining"].int)
        XCTAssertEqual(value.cash, current["cash"].int)
        XCTAssertEqual(value.daily.count, Int(today.suffix(2)))
        var refund: JSON = ["id": "return", "type": "expense", "accountId": "checking",
            "date": end, "amount": 123, "categoryId": "cat1", "payee": "Not shared"]
        var rows = data["transactions"].array + [refund]
        for (field, id) in [("pending","hold"), ("excluded","skip")] {
            refund["id"] = .string(id)
            refund[field] = true
            rows.append(refund)
            refund.remove(field)
        }
        data["transactions"] = .array(rows)
        let next = try engine.call("widgetTotals", [data, end])
        XCTAssertEqual(next["spending"].int, value.spending - 123)
        XCTAssertFalse(String(decoding: try next.encoded(), as: UTF8.self).contains("Not shared"))
        let initial = try engine.call("initial", [end])
        XCTAssertTrue(try engine.call("widgetTotals", [initial, end]).isNull)
    }

    #if targetEnvironment(simulator)
    @MainActor func testConsentAndServerSwitch() async throws {
        let service = AuthenticationFixture()
        let file = WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let name = UUID().uuidString
        let prefs = try XCTUnwrap(UserDefaults(suiteName: name))
        defer {
            try? file.replace(with: nil)
            prefs.removePersistentDomain(forName: name)
        }
        var reloads = 0
        let widgets = WidgetPublisher(file: file, preferences: prefs) { reloads += 1 }
        let store = BudgetStore(local: service.folder, vault: service, monitor: nil, http: service.client,
            widgets: widgets)
        await store.start()
        for address in ["house.example.test/budget", "other.example.test"] {
            let server = try await service.client.discover(address)
            let credential = try await service.client.connect(server, key: "exampleonly")
            try await store.signIn(credential)
            XCTAssertNil(file.read())
            XCTAssertFalse(store.widgetsEnabled)
            store.enableWidgets(true)
            let saved = try XCTUnwrap(file.read())
            XCTAssertNotNil(saved.totals)
            XCTAssertLessThanOrEqual(saved.expires, credential.expires)
            let count = reloads
            store.day = shifted(store.today, by: -40)
            store.updateWidgets()
            XCTAssertEqual(file.read(), saved)
            XCTAssertEqual(reloads, count)
            store.enableWidgets(false)
            XCTAssertNil(file.read())
            store.enableWidgets(true)
            await store.signOut()
            XCTAssertNil(file.read())
        }
    }
    #endif
}
