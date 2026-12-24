import XCTest

@testable import PhooeyBudget

private final class MemoryVault: CredentialStorage {
    var key: Credential? = Credential(
        token: "test", expires: .now.addingTimeInterval(3600), user: "u", household: "one")
    func load() -> Credential? { key }
    func save(_ value: Credential) throws { key = value }
    func clear() { key = nil }
}

@MainActor private final class HouseholdService {
    let engine = LedgerEngine()
    let local = LocalLedger(folder: URL.temporaryDirectory.appending(path: newID()))
    let vault = MemoryVault()
    var reachable = true
    var loseReply = false
    var rejectWrite = false
    var scanFailure: ServiceError?
    var unauthorized = false
    var role: JSON = "editor"
    var removed = false
    var ledger: JSON
    var writes: [Data] = []
    var applied = Set<String>()
    var day: JSON { .string(householdDay(ledger)) }
    var purchase: JSON {
        [
            "kind": "transaction",
            "value": [
                "id": "new", "accountId": "checking", "type": "expense", "amount": -1447, "date": day,
                "categoryId": "cat1", "payee": "Test Market",
            ],
        ]
    }
    var paymentRows: [JSON] {
        var debit = purchase["value"]
        debit["id"] = "statement-debit"
        debit["source"] = "csv"
        debit["payee"] = "Transfer to savings"
        let credit: JSON = [
            "id": "statement-credit", "source": "csv", "accountId": "savings", "type": "income",
            "amount": 1447, "date": day, "payee": "Transfer from checking",
        ]
        return [debit, credit]
    }
    func seedUnmatchedHistory() {
        ledger["transactions"] = .array(ledger["transactions"].array + paymentRows)
    }
    init() throws { ledger = try TestHousehold.load() }
    func open() async -> BudgetStore {
        let app = BudgetStore(local: local, vault: vault, monitor: nil, perform: send)
        await app.start()
        return app
    }
    func send(_ path: String, _ token: String, _ method: String, _ body: Data?) async throws -> JSON {
        guard reachable else { throw URLError(.notConnectedToInternet) }
        if unauthorized { throw ServiceError(status: 401, message: "Session expired") }
        XCTAssertEqual(token, "test")
        if path == "/api/session" {
            let second: JSON = ["id": "two", "role": "viewer"]
            let homes: JSON = removed ? [second] : [["id": "one", "role": role], second]
            return ["userId": "u", "hosted": true, "households": homes]
        }
        if path.hasPrefix("/api/households/two/data") { return try engine.call("initial", [day]) }
        if path.hasPrefix("/api/households/one/data") { return ledger }
        XCTAssertEqual(path, "/api/households/one/actions")
        XCTAssertEqual(method, "POST")
        let bytes = try XCTUnwrap(body)
        writes.append(bytes)
        if let scanFailure { throw scanFailure }
        if rejectWrite {
            rejectWrite = false
            ledger["revision"] = .int(ledger["revision"].int + 1)
            throw ServiceError(status: 409, message: "Revision conflict")
        }
        let command = try JSONDecoder().decode(JSON.self, from: bytes)
        XCTAssertFalse(command["requestKey"].string.isEmpty)
        if applied.insert(command["requestKey"].string).inserted {
            XCTAssertEqual(command["revision"], ledger["revision"])
            ledger = try engine.call("preview", [ledger, command["action"], day, day])["data"]
        }
        if loseReply {
            loseReply = false
            throw URLError(.timedOut)
        }
        return ledger
    }
    func close() {
        try? FileManager.default.removeItem(at: local.folder)
    }
}

final class SyncTests: XCTestCase {
    @MainActor func testEditorOpeningHistoryMatchesOnceAcrossRefreshAndRelaunch() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.seedUnmatchedHistory()
        let app = await service.open()
        XCTAssertNil(app.error)
        XCTAssertEqual(service.writes.count, 1)
        let request = try JSONDecoder().decode(JSON.self, from: XCTUnwrap(service.writes.first))
        XCTAssertEqual(request["action"]["kind"], "matchTransfers")
        let matches = app.result["transferMatches"]
        XCTAssertFalse(matches["needsScan"].bool)
        XCTAssertEqual(matches["items"][0]["kind"], "automatic")
        XCTAssertEqual(matches["items"][0]["outgoing"], "statement-debit")
        let updated = try XCTUnwrap(service.local.read("u", "one"))
        XCTAssertEqual(updated.ledger, service.ledger)
        await app.refresh()
        let reopened = await service.open()
        XCTAssertEqual(reopened.result["transferMatches"], matches)
        XCTAssertEqual(service.writes.count, 1)
    }

    @MainActor func testHistoryScanWaitsForImportAndToleratesAnOlderService() async throws {
        for status in [409, 400] {
            let service = try HouseholdService()
            defer { service.close() }
            service.seedUnmatchedHistory()
            service.scanFailure = ServiceError(status: status, message: status == 409 ? "Busy" : "Unknown budget edit.")
            let app = await service.open()
            XCTAssertNil(app.error)
            XCTAssertTrue(app.online)
            XCTAssertTrue(app.result["transferMatches"]["needsScan"].bool)
            service.scanFailure = nil
            await app.refresh()
            if status == 400 {
                XCTAssertNotNil(app.transferScanIssue)
                XCTAssertEqual(service.writes.count, 1)
                service.ledger["revision"] = .int(service.ledger["revision"].int + 1)
                await app.refresh()
            }
            XCTAssertEqual(service.writes.count, 2)
            XCTAssertNil(app.transferScanIssue)
            XCTAssertFalse(app.result["transferMatches"]["needsScan"].bool)
        }
    }

    @MainActor func testViewerCanSeeCandidatesButCannotTriggerHistoryScan() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        service.seedUnmatchedHistory()
        service.role = "viewer"
        let app = await service.open()
        await app.refresh()
        XCTAssertFalse(app.canEdit)
        XCTAssertTrue(service.writes.isEmpty)
        XCTAssertTrue(app.result["transferMatches"]["needsScan"].bool)
        XCTAssertEqual(app.result["transferMatches"]["items"][0]["kind"], "suggestion")
        service.role = "editor"
        await app.refresh()
        XCTAssertTrue(app.canEdit)
        XCTAssertEqual(service.writes.count, 1)
        XCTAssertEqual(app.result["transferMatches"]["items"][0]["kind"], "automatic")
    }

    @MainActor func testOfflineEntryStillDetectsAnImportedTransferAsDuplicate() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.reachable = false
        await app.refresh()
        try await app.save(service.purchase)
        XCTAssertNil(app.entries.first?.submitted)

        // Another device imports both sides while this expense is still queued.
        service.seedUnmatchedHistory()
        let imported = try service.engine.call("preview", [
            service.ledger, ["kind":"matchTransfers"], service.day, service.day
        ])["data"]
        service.ledger = imported
        let debit = try XCTUnwrap(imported["transactions"].array.first { $0.id == "statement-debit" })
        XCTAssertEqual(debit["type"], "transfer")
        XCTAssertEqual(debit["transferOrigin"]["type"], "expense")
        XCTAssertTrue(debit["transferOrigin"]["automatic"].bool)

        service.reachable = true
        let reopened = await service.open()
        let entry = try XCTUnwrap(reopened.entries.first)
        XCTAssertEqual(entry.possibleMatch, "statement-debit")
        XCTAssertNotNil(entry.warning)
        XCTAssertNil(entry.submitted)
        XCTAssertTrue(service.writes.isEmpty)
        await reopened.resolve(entry, keep: false)
        await reopened.refresh()
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertTrue(service.writes.isEmpty)
        XCTAssertFalse(reopened.data["transactions"].array.contains { $0.id == "new" })
        XCTAssertEqual(reopened.result["transferMatches"]["items"][0]["kind"], "automatic")
    }

    @MainActor func testConflictIsPreservedUntilExplicitRetry() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.rejectWrite = true
        try await app.save(service.purchase)
        let reopened = await service.open()
        let item = try XCTUnwrap(reopened.entries.first)
        XCTAssertEqual(item.warning, "Revision conflict")
        XCTAssertNil(item.submitted)
        XCTAssertEqual(service.writes.count, 1)
        await reopened.resolve(item, keep: true)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(service.writes.count, 2)
        XCTAssertNotEqual(service.writes.first, service.writes.last)
        XCTAssertEqual(reopened.data["transactions"].array.filter { $0.id == "new" }.count, 1)
    }

    @MainActor func testUnauthorizedResponseLocksAndRequiresNewSession() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.unauthorized = true
        await app.refresh()
        XCTAssertFalse(app.authenticated)
        XCTAssertTrue(app.data.isNull)
        XCTAssertNil(service.vault.load())
        XCTAssertTrue(app.household.isNull)
    }

    @MainActor func testOfflineRestartDemotionSwitchAndReconnection() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        XCTAssertTrue(app.canEdit)
        let before = app.result["planned"]["remaining"].int
        service.reachable = false
        await app.refresh()
        XCTAssertFalse(app.online)
        try await app.save(service.purchase)
        XCTAssertEqual(app.result["planned"]["remaining"].int, before)
        XCTAssertTrue(service.writes.isEmpty)
        let reopened = await service.open()
        XCTAssertEqual(reopened.entries.map(\.id), ["new"])
        XCTAssertNil(try service.local.read("another", "one"))
        service.reachable = true
        service.role = "viewer"
        await reopened.refresh()
        XCTAssertFalse(reopened.canEdit)
        XCTAssertEqual(service.writes.count, 0)
        await reopened.refresh("two")
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.queuedCount, 1)
        service.role = "editor"
        await reopened.refresh("one")
        XCTAssertEqual(service.writes.count, 1)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.result["planned"]["remaining"].int, before - 1447)
        service.removed = true
        await reopened.refresh()
        XCTAssertEqual(reopened.household.id, "two")
        XCTAssertNil(try service.local.read("u", "one"))
    }

    @MainActor func testLostReplyRetriesExactRequestAfterRestart() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.loseReply = true
        try await app.save(service.purchase)
        XCTAssertEqual(app.entries.first?.submitted, service.writes.first)
        XCTAssertFalse(app.online)
        let reopened = await service.open()
        XCTAssertEqual(service.writes.count, 2)
        XCTAssertEqual(service.writes.first, service.writes.last)
        XCTAssertTrue(reopened.entries.isEmpty)
        XCTAssertEqual(reopened.data["transactions"].array.filter { $0.id == "new" }.count, 1)
    }

    @MainActor func testDuplicateReviewCanUseExistingOrKeepBoth() async throws {
        for keep in [false, true] {
            let service = try HouseholdService()
            defer { service.close() }
            let app = await service.open()
            service.reachable = false
            await app.refresh()
            try await app.save(service.purchase)
            var other = service.purchase
            other["value"]["id"] = "imported"
            other["value"]["payee"] = "Bank record"
            service.ledger = try service.engine.call("preview", [service.ledger, other, service.day, service.day])[
                "data"]
            service.reachable = true
            await app.refresh()
            let item = try XCTUnwrap(app.entries.first)
            XCTAssertEqual(item.possibleMatch, "imported")
            XCTAssertTrue(service.writes.isEmpty)
            await app.resolve(item, keep: keep)
            XCTAssertTrue(app.entries.isEmpty)
            XCTAssertEqual(service.writes.count, keep ? 1 : 0)
        }
    }

    @MainActor func testChangedCategoryPausesEntryAndExpiryLocksCache() async throws {
        let service = try HouseholdService()
        defer { service.close() }
        let app = await service.open()
        service.reachable = false
        await app.refresh()
        try await app.save(service.purchase)
        var categories = service.ledger["categories"].array
        let index = try XCTUnwrap(categories.firstIndex(where: { $0.id == "cat1" }))
        categories[index]["name"] = "Different"
        service.ledger["categories"] = .array(categories)
        service.reachable = true
        await app.refresh()
        XCTAssertNotNil(app.entries.first?.warning)
        XCTAssertTrue(service.writes.isEmpty)
        service.vault.key = Credential(token: "expired", expires: .distantPast, user: "u", household: "one")
        let locked = await service.open()
        XCTAssertTrue(locked.data.isNull)
        XCTAssertFalse(locked.signedIn)
    }
}

extension SyncTests {
    @MainActor func testWidgetHouseholdIsolationAndPending() async throws {
        let service = try HouseholdService()
        let file = WidgetFile(url: URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let name = UUID().uuidString
        let prefs = try XCTUnwrap(UserDefaults(suiteName: name))
        defer {
            try? file.replace(with: nil)
            prefs.removePersistentDomain(forName: name)
        }
        let publisher = WidgetPublisher(file: file, preferences: prefs) {}
        let store = BudgetStore(local: service.local, vault: service.vault, monitor: nil,
            widgets: publisher, perform: service.send)
        await store.start()
        store.enableWidgets(true)
        let first = try XCTUnwrap(file.read()?.totals)
        service.reachable = false
        await store.refresh()
        XCTAssertTrue(try XCTUnwrap(file.read()).offline)
        try await store.save(service.purchase)
        XCTAssertTrue(try XCTUnwrap(file.read()).pending)
        XCTAssertEqual(file.read()?.totals, first)
        service.reachable = true
        await store.refresh("two")
        XCTAssertNil(file.read())
        store.enableWidgets(true)
        XCTAssertNil(try XCTUnwrap(file.read()).totals)
        await store.refresh("one")
        let next = try XCTUnwrap(file.read())
        XCTAssertFalse(next.pending)
        XCTAssertEqual(next.totals?.spending, first.spending + 1447)
        service.unauthorized = true
        await store.refresh()
        XCTAssertNil(file.read())
    }
}
