import XCTest

@testable import PhooeyBudget

final class TransferPickerTests: XCTestCase {
    private let engine = LedgerEngine()
    private let day: JSON = "2026-03-18"
    private let withdrawal: JSON = [
        "id": "debit", "accountId": "checking", "date": "2026-03-10", "amount": -7500,
        "type": "expense", "categoryId": "other", "payee": "Savings deposit", "note": "Reserve",
    ]
    private let deposit: JSON = [
        "id": "credit", "accountId": "savings", "date": "2026-03-11", "amount": 7500,
        "type": "income", "payee": "From checking", "source": "csv", "reference": "fixture", "edited": false,
    ]
    private let draft: JSON = [
        "id": "draft", "accountId": "checking", "date": "2026-03-18", "amount": -7500, "type": "transfer",
    ]

    private func household(_ rows: [JSON]) throws -> JSON {
        var data = try engine.call("initial", [day])
        data["accounts"] = [
            [
                "id": "checking", "name": "Checking", "kind": "cash", "currency": "USD",
                "balance": 10000, "date": "2026-03-01",
            ],
            [
                "id": "savings", "name": "Savings", "kind": "cash", "currency": "USD",
                "balance": 0, "date": "2026-03-01",
            ],
        ]
        data["categories"] = [["id": "other", "name": "Other"]]
        data["transactions"] = .array(rows)
        return data
    }

    private func row(_ id: String, in data: JSON) throws -> JSON {
        try XCTUnwrap(data["transactions"].array.first { $0.id == id })
    }

    private func options(_ request: TransferRequest, in data: JSON) throws -> JSON {
        try engine.call("transferOptions", [data] + request.arguments)
    }

    private func apply(_ command: JSON, to data: JSON) throws -> JSON {
        try engine.call("preview", [data, command, day, day])["data"]
    }

    func testLinkExistingEntriesAndRestoreOriginalDetails() throws {
        let data = try household([withdrawal, deposit])
        let request = TransferRequest(revision: data["revision"], source: withdrawal)
        XCTAssertEqual(try options(request, in: data), ["credit"])
        let linked = try apply(request.commands(for: deposit, data: data), to: data)
        let debit = try row("debit", in: linked)
        let credit = try row("credit", in: linked)
        XCTAssertEqual(linked["transactions"].array.count, 2)
        XCTAssertFalse(debit["transferId"].string.isEmpty)
        XCTAssertEqual(debit["transferId"], credit["transferId"])
        XCTAssertEqual(debit["transferOrigin"]["categoryId"], "other")
        XCTAssertTrue(debit["categoryId"].isNull)
        XCTAssertEqual(credit["transferOrigin"]["type"], "income")
        XCTAssertEqual(credit["transferOrigin"]["automatic"], false)

        let restored = try apply(["kind": "unlinkTransfer", "left": "debit", "right": "credit"], to: linked)
        var original = try row("debit", in: restored)
        XCTAssertTrue(original["dismissed"].array.contains(deposit["id"]))
        original.remove("dismissed")
        XCTAssertEqual(original, withdrawal)
        XCTAssertEqual(try row("credit", in: restored), deposit)
    }

    func testChangeFromIncomingSideKeepsDepositAndRestoresPreviousWithdrawal() throws {
        var alternative = withdrawal
        alternative["id"] = "alternative"
        alternative["date"] = day
        let data = try household([withdrawal, deposit, alternative])
        let request = TransferRequest(revision: data["revision"], source: withdrawal)
        let linked = try apply(request.commands(for: deposit, data: data), to: data)
        let incoming = try row("credit", in: linked)
        let old = try row("debit", in: linked)
        let change = TransferRequest(revision: linked["revision"], source: incoming, previous: old)
        XCTAssertEqual(try options(change, in: linked), ["alternative"])
        XCTAssertThrowsError(try change.commands(for: old, data: linked))
        let commands = try change.commands(for: alternative, data: linked)
        XCTAssertEqual(commands.array.map { $0["kind"].string }, ["unlinkTransfer", "linkTransfer"])
        let updated = try apply(commands, to: linked)
        XCTAssertEqual(updated["revision"].int, linked["revision"].int + 1)
        let partner = try row("alternative", in: updated)
        XCTAssertFalse(partner["transferId"].string.isEmpty)
        XCTAssertEqual(try row("credit", in: updated)["transferId"], partner["transferId"])
        let restored = try row("debit", in: updated)
        XCTAssertTrue(restored["transferId"].isNull)
        XCTAssertEqual(restored["type"], "expense")
        XCTAssertEqual(restored["categoryId"], "other")
    }

    func testNewWithdrawalReusesDepositAndUnlinksToStandaloneTransfer() throws {
        let data = try household([deposit])
        let request = TransferRequest(revision: data["revision"], source: draft, newSource: true)
        XCTAssertEqual(try options(request, in: data), ["credit"])
        let commands = try request.commands(for: deposit, data: data)
        XCTAssertEqual(commands.array.map { $0["kind"].string }, ["transaction", "linkTransfer"])
        let linked = try apply(commands, to: data)
        XCTAssertEqual(linked["transactions"].array.count, data["transactions"].array.count + 1)
        let added = try row("draft", in: linked)
        XCTAssertEqual(added["payee"], "To Savings")
        XCTAssertEqual(added["amount"], draft["amount"])
        XCTAssertEqual(added["transferOrigin"]["type"], "transfer")
        XCTAssertFalse(added["transferId"].string.isEmpty)
        XCTAssertEqual(try row("credit", in: linked)["transferId"], added["transferId"])
        let restored = try apply(["kind": "unlinkTransfer", "left": "draft", "right": "credit"], to: linked)
        var original = try row("credit", in: restored)
        original.remove("dismissed")
        XCTAssertEqual(original, deposit)
        XCTAssertEqual(try row("draft", in: restored)["type"], "transfer")
        let relink = TransferRequest(revision: restored["revision"], source: original)
        XCTAssertEqual(try options(relink, in: restored), ["draft"])
    }

    func testChangingDirectTransferPreservesBothRowsAndRejectsBrokenPairs() throws {
        let data = try household([deposit])
        let linked = try apply(
            [
                "kind": "transfer", "from": "checking", "to": "savings", "date": day, "amount": 7500,
            ], to: data)
        let pair = linked["transactions"].array.filter { !$0["transferId"].isNull }
        let debit = try XCTUnwrap(pair.first { $0["amount"].int < 0 })
        let old = try XCTUnwrap(pair.first { $0["amount"].int > 0 })
        let request = TransferRequest(revision: linked["revision"], source: debit, previous: old)
        XCTAssertEqual(try options(request, in: linked), ["credit"])
        let changed = try apply(request.commands(for: deposit, data: linked), to: linked)
        XCTAssertEqual(changed["transactions"].array.count, 3)
        XCTAssertEqual(try row(debit.id, in: changed)["transferId"], try row("credit", in: changed)["transferId"])
        let restored = try row(old.id, in: changed)
        XCTAssertTrue(restored["transferId"].isNull)
        XCTAssertEqual(restored["type"], "transfer")
        XCTAssertEqual(restored["amount"], old["amount"])

        var damaged = linked
        var incomplete = old
        incomplete["transferOrigin"] = ["type": "income", "automatic": false]
        damaged["transactions"] = .array([deposit, debit, incomplete])
        XCTAssertThrowsError(try options(request, in: damaged))
        let matches = try engine.call("transferMatches", [damaged, debit["id"], 0, "manual"])
        XCTAssertEqual(matches["items"][0]["canUnlink"], false)
    }

    func testLinkReinvestedDividendInOneAccount() throws {
        var dividend = deposit
        dividend["accountId"] = withdrawal["accountId"]
        dividend["amount"] = 64
        dividend["payee"] = "Dividend"
        var purchase = withdrawal
        purchase["amount"] = -64
        purchase["payee"] = "Reinvestment"
        let data = try household([dividend, purchase])
        let request = TransferRequest(revision: data["revision"], source: dividend)
        XCTAssertEqual(try options(request, in: data), ["debit"])
        let linked = try apply(request.commands(for: purchase, data: data), to: data)
        let match = try engine.call("transferMatches", [linked, dividend["id"]])["items"][0]
        XCTAssertEqual(match["kind"], "manual")
        XCTAssertEqual(match["canUnlink"], true)
    }

    func testInvalidPartnersAreExcludedAndCannotBeLinked() throws {
        var pending = deposit
        pending["id"] = "pending"
        pending["pending"] = true
        var synthetic = deposit
        synthetic["id"] = "adjustment"
        synthetic["type"] = "transfer"
        synthetic["source"] = "manual"
        synthetic["rawPayee"] = "Balance adjustment"
        var mismatch = deposit
        mismatch["id"] = "mismatch"
        mismatch["amount"] = 7499
        let data = try household([withdrawal, pending, synthetic, mismatch, deposit])
        let request = TransferRequest(revision: data["revision"], source: withdrawal)
        XCTAssertEqual(try options(request, in: data), ["credit"])
        XCTAssertThrowsError(try request.commands(for: withdrawal, data: data))
        for row in [pending, synthetic, mismatch] {
            XCTAssertThrowsError(try apply(["kind": "linkTransfer", "left": "debit", "right": row["id"]], to: data))
        }
    }

    func testStaleRevisionChangedPartnerAndDuplicateDraftAreRejected() throws {
        var data = try household([withdrawal, deposit])
        let request = TransferRequest(revision: data["revision"], source: withdrawal)
        var changed = deposit
        changed["note"] = "Changed"
        XCTAssertThrowsError(try request.commands(for: changed, data: data))
        var collision = draft
        collision["id"] = withdrawal["id"]
        let duplicate = TransferRequest(revision: data["revision"], source: collision, newSource: true)
        XCTAssertThrowsError(try options(duplicate, in: data))
        XCTAssertThrowsError(try duplicate.commands(for: deposit, data: data))
        data["revision"] = .int(data["revision"].int + 1)
        XCTAssertThrowsError(try request.commands(for: deposit, data: data))
    }

    func testBlankAmountOffersPositiveSameCurrencyChoicesIncludingSourceAccount() throws {
        var blank = draft
        blank["amount"] = 0
        var foreign = deposit
        foreign["id"] = "cad-credit"
        foreign["accountId"] = "cad"
        var local = deposit
        local["id"] = "local"
        local["accountId"] = "checking"
        var negative = withdrawal
        negative["accountId"] = "savings"
        var data = try household([deposit, foreign, local, negative])
        data["accounts"] = .array(
            data["accounts"].array + [
                ["id": "cad", "name": "Travel", "kind": "cash", "currency": "CAD", "balance": 0, "date": "2026-03-01"]
            ])
        let request = TransferRequest(revision: data["revision"], source: blank, newSource: true)
        XCTAssertEqual(try options(request, in: data), ["credit", "local"])
        XCTAssertThrowsError(try request.commands(for: deposit, data: data))
        let entered = TransferRequest(revision: data["revision"], source: draft, newSource: true)
        XCTAssertTrue(try options(entered, in: data).array.contains(foreign["id"]))
    }
}
