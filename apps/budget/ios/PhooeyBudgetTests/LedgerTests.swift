import XCTest

@testable import PhooeyBudget

final class LedgerTests: XCTestCase {
    private struct Fixture {
        let engine = LedgerEngine()
        var data: JSON
        let day: JSON

        init() throws {
            data = try TestHousehold.load()
            day = try engine.call("dateInZone", [data["settings"]["timeZone"]])
        }

        mutating func save(_ action: JSON) throws {
            data = try engine.call("preview", [data, action, day, day])["data"]
        }

        func entry(_ id: String, amount: Int, account: String = "checking") -> JSON {
            [
                "id": .string(id), "accountId": .string(account), "date": day, "payee": "Test purchase",
                "type": amount < 0 ? "expense" : "income", "amount": .int(amount),
            ]
        }
    }

    func testRegisterGroupsInDateOrderWithoutCombiningCurrencies() {
        let records: [JSON] = [
            ["id": "a", "date": "2026-08-12", "currency": "EUR", "amount": -1950],
            ["id": "b", "date": "2026-08-12", "currency": "USD", "amount": 2000],
            ["id": "c", "date": "2026-08-12", "currency": "EUR", "amount": 450],
            ["id": "d", "date": "2026-08-11", "currency": "USD", "amount": -2000],
        ]
        func groups(_ rows: [JSON]) -> [RegisterDay] {
            RegisterDay.sections(rows: rows, currency: { $0["currency"].string }, amount: { $0["amount"].int })
        }
        let days = groups(records)
        XCTAssertEqual(days.map(\.id), ["2026-08-12", "2026-08-11"])
        XCTAssertEqual(days.first?.rows.map(\.id), ["a", "b", "c"])
        XCTAssertEqual(days.first?.net, ["EUR": -1500, "USD": 2000])
        XCTAssertEqual(days.last?.net, ["USD": -2000])
        XCTAssertEqual(groups(Array(records.reversed())).map(\.id), ["2026-08-11", "2026-08-12"])
        XCTAssertTrue(groups([]).isEmpty)
    }

    func testRegisterNetIncludesOnlyVisibleSplitAmounts() {
        let records: [JSON] = [
            [
                "id": "split", "date": "2026-08-12", "amount": -3000,
                "splits": [
                    ["categoryId": "a", "amount": -1000], ["categoryId": "b", "amount": -1700],
                    ["categoryId": "a", "amount": -300],
                ],
            ],
            ["id": "refund", "date": "2026-08-12", "categoryId": "a", "amount": 1300],
            ["id": "other", "date": "2026-08-12", "categoryId": "b", "amount": -350],
        ]
        let filter = RegisterFilter(category: "a")
        let days = RegisterDay.sections(rows: records.filter(filter.accepts), currency: { _ in "USD" }) {
            filter.amount($0) ?? 0
        }
        XCTAssertEqual(days.first?.rows.map(\.id), ["split", "refund"])
        XCTAssertEqual(days.first?.net, ["USD": 0])
    }

    func testInlineCreationAndPartialRefund() throws {
        var fixture = try Fixture()
        var entry = fixture.entry("mobile-entry", amount: -5100)
        entry["splits"] = [
            ["amount": -4100, "categoryId": "cat1"], ["amount": -1000, "categoryId": "mobile-category"],
        ]
        try fixture.save([
            ["kind": "category", "value": ["id": "mobile-category", "name": "Mobile category"]],
            ["kind": "payee", "value": ["id": "mobile-payee", "name": "Test purchase", "aliases": []]],
            ["kind": "template", "value": ["id": "mobile-template", "entry": entry, "name": "Test template"]],
            ["kind": "transaction", "value": entry],
        ])
        XCTAssertEqual(fixture.data["transactions"].array.last?["payeeId"].string, "mobile-payee")
        XCTAssertEqual(fixture.data["templates"].array.last?["entry"].id, "mobile-entry")

        var refund = fixture.entry("mobile-refund", amount: 1000)
        refund["type"] = "expense"
        refund["refundOf"] = entry["id"]
        refund["refundSplit"] = 1
        try fixture.save(["kind": "transaction", "value": refund])
        XCTAssertEqual(fixture.data["transactions"].array.last?["categoryId"].string, "mobile-category")

        let revision = fixture.data["revision"]
        refund["id"] = "extra-refund"
        XCTAssertThrowsError(try fixture.save(["kind": "transaction", "value": refund]))
        XCTAssertThrowsError(try fixture.save(["kind": "trashRows", "ids": [entry["id"]]]))
        XCTAssertEqual(fixture.data["revision"], revision)
        try fixture.save(["kind": "trashRows", "ids": ["mobile-entry", "mobile-refund"]])
        let group = try XCTUnwrap(fixture.data["trash"].array.last)
        XCTAssertEqual(group["rows"].array.count, 2)
        try fixture.save(["kind": "restoreRows", "id": group["id"]])
        XCTAssertTrue(fixture.data["transactions"].array.contains { $0.id == "mobile-refund" })
    }

    func testFundingLegsAndTransferTrashAreAtomic() throws {
        var fixture = try Fixture()
        var entry = fixture.entry("mobile-funded", amount: -5100)
        entry["splits"] = [["amount": -4100, "categoryId": "cat1"], ["amount": -1000, "categoryId": "cat2"]]
        try fixture.save([
            "kind": "fundPayment", "value": entry,
            "payments": [["accountId": "checking", "amount": 2100], ["accountId": "savings", "amount": 3000]],
        ])
        let legs = Array(fixture.data["transactions"].array.suffix(2))
        XCTAssertEqual(legs[0]["paymentId"], legs[1]["paymentId"])
        XCTAssertFalse(legs[0]["paymentId"].isNull)
        XCTAssertEqual(legs.reduce(0) { $0 + $1["amount"].int }, -5100)
        XCTAssertEqual(legs.flatMap { $0["splits"].array }.reduce(0) { $0 + $1["amount"].int }, -5100)
        try fixture.save(["kind": "trashRows", "ids": [legs[0]["id"]]])
        XCTAssertEqual(fixture.data["trash"].array.last?["rows"].array.count, 2)

        try fixture.save(["kind": "transfer", "from": "checking", "to": "savings", "amount": 2400, "date": fixture.day])
        let pair = Array(fixture.data["transactions"].array.suffix(2))
        XCTAssertEqual(pair[0]["amount"].int + pair[1]["amount"].int, 0)
        XCTAssertTrue(LedgerColumn.amount.protected(pair[0]))
        try fixture.save(["kind": "trashRows", "ids": [pair[1]["id"]]])
        XCTAssertEqual(fixture.data["trash"].array.last?["rows"].array.count, 2)
    }

    func testSpreadsheetPreviewHistoryRulesAndReconciliation() throws {
        var fixture = try Fixture()
        let pasted = try fixture.engine.call(
            "previewPaste",
            [
                fixture.data, [], ["date", "payee", "amount"],
                [[fixture.day, "Sheet cafe", "-4.50"], [fixture.day, "Bad", "oops"]],
                fixture.day, "checking",
            ])
        XCTAssertFalse(pasted[1]["error"].string.isEmpty)
        XCTAssertEqual(pasted[0]["value"]["amount"].int, -450)
        try fixture.save(["kind": "editRows", "label": "Paste", "rows": [pasted[0]["value"]]])
        let edit = try XCTUnwrap(fixture.data["edits"].array.last)
        try fixture.save(["kind": "undoRows", "id": edit["id"]])
        XCTAssertFalse(fixture.data["transactions"].array.contains { $0["payee"].string == "Sheet cafe" })
        try fixture.save(["kind": "redoRows", "id": edit["id"]])

        let rule: JSON = ["id": "mobile-rule", "match": "Sheet cafe", "categoryId": "cat1", "setNote": "Reviewed"]
        try fixture.save(["kind": "rule", "value": rule])
        let preview = try fixture.engine.call("previewRun", [fixture.data, rule]).array
        XCTAssertEqual(preview.count, 1)
        try fixture.save(["kind": "applyRule", "ruleId": rule["id"], "ids": .array(preview.map { $0["before"]["id"] })])
        XCTAssertEqual(fixture.data["transactions"].array.last?["note"].string, "Reviewed")

        try fixture.save(["kind": "reconcile", "date": fixture.day, "accountId": "checking", "balance": 550023])
        let posted = fixture.data["transactions"].array.filter { !$0["pending"].bool }
        let totals = try fixture.engine.call(
            "balancesAt", [fixture.data, fixture.data["accounts"], .array(posted), fixture.day, "USD"])
        XCTAssertEqual(totals["balances"].array.first { $0["accountId"].string == "checking" }?["balance"].int, 550023)
    }

    func testDuplicatesRespectRefundsAndDismissals() throws {
        let fixture = try Fixture()
        var purchase = fixture.entry("original", amount: -1234)
        var duplicate = fixture.entry("copy", amount: -1234)
        let transfer = fixture.entry("incoming", amount: 1234, account: "savings")
        XCTAssertTrue(LedgerMatch.duplicates([purchase, transfer]).isEmpty)
        duplicate["providerId"] = "bank-copy"
        let match = LedgerMatch.duplicates([purchase, duplicate])
        XCTAssertEqual(match.first?.action["keep"].string, "copy")
        purchase["dismissed"] = ["copy"]
        XCTAssertTrue(LedgerMatch.duplicates([purchase, duplicate]).isEmpty)
        var refund = fixture.entry("linked", amount: 100)
        refund["refundOf"] = purchase["id"]
        XCTAssertEqual(LedgerMatch.eligible([purchase, duplicate, refund]).map(\.id), ["copy"])
        duplicate["date"] = .string(shifted(fixture.day.string, by: -8))
        purchase.remove("dismissed")
        XCTAssertTrue(LedgerMatch.duplicates([purchase, duplicate]).isEmpty)
    }

    func testProtectedColumnsTagCleanupAndSafeClipboard() {
        let imported: JSON = ["source": "simplefin", "amount": -450]
        XCTAssertTrue(LedgerColumn.amount.protected(imported))
        XCTAssertFalse(LedgerColumn.note.protected(imported))
        XCTAssertTrue(LedgerColumn.baseAmount.protected([:]))
        XCTAssertEqual(Ledger.splitTags(" Blue, blue, Green , , BLUE"), ["Blue", "Green"])
        XCTAssertEqual(LedgerColumn.clipboardCell("=B2+1"), "'=B2+1")
        XCTAssertEqual(LedgerColumn.clipboardCell("-45.50"), "-45.50")
        XCTAssertEqual(LedgerColumn.clipboardCell("A\tB\nC"), "A B C")
    }
}

extension LedgerTests {
    func testTransferPairMatchesHistoryAndRestoresCategory() throws {
        var fixture = try Fixture()
        var outgoing = fixture.entry("payment", amount: -7299)
        outgoing["categoryId"] = "cat1"
        outgoing["date"] = .string(shifted(fixture.day.string, by: -3))
        let incoming = fixture.entry("deposit", amount: 7299, account: "savings")
        fixture.data["transactions"] = .array(fixture.data["transactions"].array + [outgoing, incoming])
        let scan = try fixture.engine.call("transferMatches", [fixture.data])
        XCTAssertTrue(scan["needsScan"].bool)
        try fixture.save(["kind": "matchTransfers"])
        let detail = try fixture.engine.call("transferMatches", [fixture.data, "deposit"])
        let automatic = try fixture.engine.call("transferMatches", [fixture.data, "", 0, "automatic"])
        XCTAssertEqual(detail["items"], automatic["items"])
        let rows = Dictionary(uniqueKeysWithValues: fixture.data["transactions"].array.map { ($0.id, $0) })
        let revision = fixture.data["revision"]
        let pair = try XCTUnwrap(TransferPair(item: detail["items"][0], rows: rows, revision: revision))
        XCTAssertEqual(pair.kind, "automatic")
        XCTAssertEqual(pair.outgoing.id, "payment")
        XCTAssertEqual(pair.incoming.id, "deposit")
        XCTAssertEqual(pair.outgoing["transferOrigin"]["categoryId"], "cat1")
        XCTAssertThrowsError(try pair.command(.link, revision: revision))
        XCTAssertThrowsError(try pair.command(.unlink, revision: .int(revision.int + 1)))
        try fixture.save(try pair.command(.unlink, revision: revision))
        try fixture.save(["kind": "matchTransfers"])
        let restored = try XCTUnwrap(fixture.data["transactions"].array.first { $0.id == outgoing.id })
        XCTAssertEqual(restored["categoryId"], "cat1")
        XCTAssertEqual(restored["type"], "expense")
        XCTAssertTrue(restored["transferId"].isNull)
        XCTAssertEqual(try fixture.engine.call("transferMatches", [fixture.data, "deposit"])["items"], [])
        XCTAssertEqual(try fixture.engine.call("transferCandidates", [fixture.data, "deposit"]), ["payment"])
    }

    func testAmbiguousTransfersRequireReviewAndManualSearchCanRecoverDismissedPair() throws {
        var fixture = try Fixture()
        let outgoing = fixture.entry("withdraw", amount: -6291)
        let incoming = fixture.entry("credit", amount: 6291, account: "savings")
        var other = incoming
        other["id"] = "alternate"
        try fixture.save(.array([incoming, other, outgoing].map { ["kind": "transaction", "value": $0] }))
        let result = try fixture.engine.call("transferMatches", [fixture.data, "withdraw", 0, "suggestion"])
        XCTAssertEqual(result["items"].array.count, 2)
        let rows = Dictionary(uniqueKeysWithValues: fixture.data["transactions"].array.map { ($0.id, $0) })
        let revision = fixture.data["revision"]
        let pair = try XCTUnwrap(TransferPair(item: result["items"][0], rows: rows, revision: revision))
        XCTAssertThrowsError(try pair.command(.unlink, revision: revision))
        try fixture.save(try pair.command(.dismiss, revision: revision))
        try fixture.save(["kind": "matchTransfers"])
        let remaining = try fixture.engine.call("transferMatches", [fixture.data, "withdraw"])
        XCTAssertEqual(remaining["items"].array.count, 1)
        XCTAssertTrue(remaining["eligible"].bool)
        let choices = try fixture.engine.call("transferCandidates", [fixture.data, "withdraw"])
        XCTAssertTrue(choices.array.contains(pair.incoming["id"]))
        let manual = TransferPair(first: pair.incoming, second: pair.outgoing, revision: fixture.data["revision"])
        XCTAssertEqual(manual.outgoing.id, "withdraw")
        try fixture.save(try manual.command(.link, revision: fixture.data["revision"]))
        let updated = try fixture.engine.call("transferMatches", [fixture.data, "withdraw", 0, "manual"])
        XCTAssertEqual(updated["items"][0]["incoming"], pair.incoming["id"])
        XCTAssertTrue(updated["items"][0]["canUnlink"].bool)
        XCTAssertFalse(updated["eligible"].bool)
    }
}
