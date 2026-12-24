import XCTest

@testable import PhooeyBudget

final class BudgetTests: XCTestCase {
    private let date: JSON = "2026-12-12"

    func testMoneyAndHouseholdCalendar() throws {
        XCTAssertEqual(minorUnits("42.50", "USD"), 4250)
        XCTAssertNil(minorUnits("42.501", "USD"))
        XCTAssertEqual(minorUnits("−10", "JPY"), -10)
        XCTAssertNil(minorUnits("3.5", "JPY"))
        XCTAssertEqual(minorUnits("0.012", "KWD"), 12)
        XCTAssertNil(minorUnits("1e4", "USD"))
        XCTAssertEqual(shifted("2028-02-28", by: 1), "2028-02-29")
        let when = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-01T02:00:00Z"))
        XCTAssertEqual(householdDay(["settings": ["timeZone": "America/New_York"]], now: when), "2026-11-30")
    }

    func testReportCalendarAndCustomDates() throws {
        let engine = LedgerEngine()
        let data = try engine.call("initial", [date])
        let cases: [(JSON, JSON, JSON)] = [
            ("month", "2026-12-01", "2026-12-31"),
            ("lastMonth", "2026-11-01", "2026-11-30"),
            ("quarter", "2026-10-01", "2026-12-31"),
            ("year", "2026-01-01", "2026-12-31"),
            (["start": date, "end": date], date, date),
        ]
        for (selection, start, end) in cases {
            let result = try engine.call("calculateReport", [data, date, selection, [:]])
            XCTAssertEqual(result["report"]["start"], start)
            XCTAssertEqual(result["report"]["end"], end)
            XCTAssertEqual(result["trend"].array.first?["start"], start)
        }
    }

    func testMovingLimitChangesFoodWithoutChangingBank() throws {
        let engine = LedgerEngine()
        let empty = try engine.call("initial", [date])
        let setup: JSON = [
            [
                "kind": "account",
                "value": [
                    "id": "a", "name": "Bank", "balance": 200000, "currency": "USD", "kind": "cash",
                    "date": "2026-11-30",
                ],
            ],
            ["kind": "category", "value": ["id": "g", "name": "Groceries"]],
            ["kind": "category", "value": ["id": "d", "name": "Dining"]],
            ["kind": "category", "value": ["id": "travel", "name": "Travel"]],
            [
                "kind": "budget",
                "value": [
                    "id": "food", "name": "Food", "from": "2026-12-01", "amount": 20000, "categories": ["g"],
                    "rollover": true,
                ],
            ],
            [
                "kind": "budget",
                "value": [
                    "id": "dining", "name": "Dining", "from": "2026-12-01", "amount": 5000, "categories": ["d"],
                    "rollover": false,
                ],
            ],
            [
                "kind": "transaction",
                "value": [
                    "id": "t", "accountId": "a", "type": "expense", "amount": -4250, "payee": "Grocer",
                    "categoryId": "g", "date": date,
                ],
            ],
            [
                "kind": "transaction",
                "value": [
                    "id": "x", "accountId": "a", "type": "expense", "amount": -500, "payee": "Other", "date": date,
                ],
            ],
        ]
        func food(_ report: JSON) throws -> JSON {
            try XCTUnwrap(report["plan"]["budgets"].array.first { $0["budgetId"] == "food" })
        }
        let original = try engine.call("preview", [empty, setup, date, date])
        let report = original["result"]
        XCTAssertEqual(try food(report)["remaining"], 15750)
        XCTAssertEqual(try food(report)["transactionIds"], ["t"])
        XCTAssertEqual(report["outsideSpent"], 500)
        let move: JSON = [
            "kind": "plan",
            "value": [
                "type": "move", "id": "one", "period": "2026-12-01", "source": "dining", "destination": "food",
                "amount": 2500,
            ],
        ]
        let changed = try engine.call("preview", [original["data"], move, date, date])
        XCTAssertEqual(try food(changed["result"])["remaining"], 18250)
        XCTAssertEqual(changed["result"]["balances"], report["balances"])
        let next = try engine.call("summary", [changed["data"], "2027-01-01", date])
        XCTAssertEqual(try food(next)["carry"], 18250)
    }

    func testEnvelopeFundingUsesHouseholdTodayAndPreservesCash() throws {
        let engine = LedgerEngine()
        let now = JSON.string(householdDay(["settings": ["timeZone": "UTC"]]))
        let empty = try engine.call("initial", [now])
        let setup: JSON = [
            [
                "kind": "account",
                "value": [
                    "id": "a", "name": "Bank", "balance": 200000, "currency": "USD", "kind": "cash", "date": now,
                ],
            ],
            ["kind": "category", "value": ["id": "travel", "name": "Travel"]],
        ]
        let initial = try engine.call("preview", [empty, setup, now, now])
        let envelopes: JSON = [
            ["kind": "funding", "value": ["id": "household", "accounts": ["a"], "days": 30]],
            [
                "kind": "envelope",
                "value": ["id": "trip", "name": "Vacation", "from": now, "categories": ["travel"], "target": 100000],
                "opening": 20000,
            ],
        ]
        let funded = try engine.call("preview", [initial["data"], envelopes, now, now])
        XCTAssertEqual(funded["result"]["envelope"]["rows"][0]["balance"], 20000)
        XCTAssertEqual(funded["result"]["balances"], initial["result"]["balances"])
    }

    func testExportsAndPivot() throws {
        let engine = LedgerEngine()
        let d = try TestHousehold.load()
        let now = JSON.string(householdDay(d))
        let report = try engine.call("summary", [d, now, now])
        let sheet = try engine.call("exportRows", [d, d["transactions"], "xlsx"])
        let files = try engine.call("unpack", [sheet])
        XCTAssertTrue(files["xl/worksheets/sheet4.xml"].string.contains("Split index"))
        let table = try engine.call("pivot", [d, report, "category", "payee"])
        XCTAssertTrue(table["columns"].array.contains("Market House"))
        XCTAssertEqual(table["cells"]["Groceries"]["Market House"]["amount"], 4250)
        let csv = try engine.call("exportRows", [d, d["transactions"], "csv"])
        XCTAssertTrue(csv.string.contains("Market House"))
    }
}
