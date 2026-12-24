import Foundation
import Observation
import WidgetKit

/// Only the app can calculate totals. The extension has no ledger or credential access.
@MainActor @Observable final class WidgetPublisher {
    private let file: WidgetFile
    private let preferences: UserDefaults
    private let reload: () -> Void
    @ObservationIgnored private var cached: (scope: String, revision: Int, day: String, totals: WidgetSnapshot.Totals?)?
    private(set) var last: WidgetSnapshot?

    static func live() -> WidgetPublisher? {
        guard let file = WidgetFile.shared else { return nil }
        return WidgetPublisher(file: file, preferences: .standard) {
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    init(file: WidgetFile, preferences: UserDefaults, reload: @escaping () -> Void) {
        self.file = file
        self.preferences = preferences
        self.reload = reload
    }

    func enabled(_ scope: String) -> Bool { preferences.bool(forKey: "widgets." + scope) }

    func set(_ enabled: Bool, for scope: String) {
        preferences.set(enabled, forKey: "widgets." + scope)
        if !enabled { clear() }
    }

    func clear() {
        cached = nil
        let hadData = last != nil || FileManager.default.fileExists(atPath: file.url.path)
        last = nil
        do { try file.replace(with: nil) }
        catch {
            // If removal fails, invalidate the payload rather than serve another scope.
            try? Data().write(to: file.url, options: [.atomic, .completeFileProtection])
        }
        if hadData { reload() }
    }

    func publish(_ store: BudgetStore, expires: Date, now: Date = .now) {
        guard store.authenticated, !store.data.isNull, !store.household.id.isEmpty,
            enabled(store.scope), store.updated <= now else { clear(); return }
        let day = householdDay(store.data, now: now)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: store.data["settings"]["timeZone"].string) ?? .current
        guard let midnight = calendar.dateInterval(of: .day, for: now)?.end else { clear(); return }
        let deadline = min(expires, midnight, store.updated.addingTimeInterval(86_400))
        guard deadline > now else { clear(); return }
        do {
            let revision = store.data["revision"].int
            if cached?.scope != store.scope || cached?.revision != revision || cached?.day != day {
                let value = try store.evaluate("widgetTotals", [store.data, .string(day)])
                let totals = try JSONDecoder().decode(WidgetSnapshot.Totals?.self, from: value.encoded())
                cached = (store.scope, revision, day, totals)
            }
            let snapshot = WidgetSnapshot(updated: store.updated, expires: deadline,
                offline: !store.online, pending: !store.entries.isEmpty, totals: cached?.totals)
            // Do not spend a WidgetKit reload on every unchanged 45-second poll.
            if let last, last.totals == snapshot.totals, last.pending == snapshot.pending,
                last.offline == snapshot.offline, last.expires == deadline,
                snapshot.updated.timeIntervalSince(last.updated) < 900 { return }
            try file.replace(with: snapshot)
            last = snapshot
            reload()
        } catch { clear() }
    }
}
