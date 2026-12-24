import XCTest

@testable import PhooeyBudget

final class CashHistoryTests: XCTestCase {
    func testManualOpenBankCloseAndReconciliation() throws {
        let engine = LedgerEngine()
        let data: JSON = [
            "settings": ["currency": "USD"],
            "accounts": [
                ["id": "manual", "kind": "cash", "currency": "USD", "balance": 10000, "date": "2026-02-28"],
                [
                    "id": "feed", "kind": "cash", "currency": "USD", "balance": 25000, "date": "2026-03-01",
                    "providerId": "bank",
                ],
                [
                    "id": "closed", "kind": "cash", "currency": "USD", "balance": 9000, "date": "2026-02-28",
                    "archived": true,
                ],
                [
                    "id": "ignored", "kind": "cash", "currency": "USD", "balance": 9500, "date": "2026-02-28",
                    "excluded": true,
                ],
                ["id": "other", "kind": "cash", "currency": "CAD", "balance": 39000, "date": "2026-02-28"],
            ],
            "observations": [["accountId": "manual", "balance": 15000, "date": "2026-03-02"]],
            "transactions": [
                ["accountId": "manual", "amount": 1000, "date": "2026-02-28"],
                ["accountId": "manual", "amount": -500, "date": "2026-03-01"],
                ["accountId": "feed", "amount": 5000, "date": "2026-03-01"],
                ["accountId": "manual", "amount": -300, "date": "2026-03-02"],
                ["accountId": "feed", "amount": 700, "date": "2026-03-02", "pending": true],
                ["accountId": "feed", "amount": -1200, "date": "2026-03-03"],
                ["accountId": "manual", "amount": -250, "date": "2026-03-04"],
            ],
        ]
        let period: JSON = ["start": "2026-03-01", "end": "2026-04-01"]
        let rows = try engine.call("cashHistory", [data, period, "2026-03-03"]).array
        XCTAssertEqual(rows.map { $0["balance"].int }, [11000, 35500, 40000, 38800])
        XCTAssertEqual(rows.last?["day"].string, "2026-03-03")
        XCTAssertEqual(try engine.call("cashHistory", [data, period, "2026-02-22"]).array, [])
        let none: JSON = ["accounts": [], "settings": ["currency": "USD"]]
        XCTAssertTrue(try engine.call("cashHistory", [none, period, "2026-03-03"]).array.isEmpty)
    }

    func testOlderEntriesStartHistoryMidPeriodAndCarryIntoNextPeriod() throws {
        let engine = LedgerEngine()
        let data: JSON = [
            "settings": ["currency": "USD"],
            "accounts": [
                ["id": "feed", "kind": "cash", "currency": "USD", "balance": 10000,
                 "date": "2026-03-03", "providerId": "bank"]
            ],
            "observations": [],
            "transactions": [
                ["accountId": "feed", "amount": -500, "date": "2026-03-03"],
                ["accountId": "feed", "amount": -300, "date": "2026-02-27"],
                ["accountId": "feed", "amount": 2000, "date": "2026-03-01"],
                ["accountId": "feed", "amount": -800, "date": "2026-02-12", "pending": true],
            ],
        ]
        let feb: JSON = ["start": "2026-02-01", "end": "2026-03-01"]
        let mar: JSON = ["start": "2026-03-01", "end": "2026-04-01"]
        let early = try engine.call("cashHistory", [data, feb, "2026-03-03"]).array
        XCTAssertEqual(early.first?["day"].string, "2026-02-26")
        XCTAssertEqual(early.map { $0["balance"].int }, [8800, 8500, 8500])
        let later = try engine.call("cashHistory", [data, mar, "2026-03-03"]).array
        XCTAssertEqual(later.map { $0["balance"].int }, [8500, 10500, 10500, 10000])
    }

    func testMatchesEngineAtEachSample() throws {
        let engine = LedgerEngine()
        let ledger = try TestHousehold.load(includeTransfers: true)
        let today = householdDay(ledger)
        let from = shifted(today, by: -64)
        let period: JSON = ["start": .string(from), "end": .string(shifted(today, by: 1))]
        let series = try engine.call("cashHistory", [ledger, period, .string(today)]).array
        XCTAssertEqual(series.count, 49)
        XCTAssertEqual(series.last?["day"].string, today)
        for point in series {
            let result = try engine.call("calculate", [ledger, point["day"]])
            XCTAssertEqual(point["balance"], result["cash"], point["day"].string)
        }
    }
}
