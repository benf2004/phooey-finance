import XCTest

@testable import PhooeyBudget

final class LimitDraftTests: XCTestCase {
    private let engine = LedgerEngine()
    private let feb: JSON = "2028-02-01"
    private var settings: JSON { ["from": feb, "rollover": false, "strategy": "fixed"] }

    private func household() throws -> JSON {
        var data = try engine.call("initial", ["2028-01-01"])
        data["categories"] = [
            ["id": "food", "name": "Food"],
            ["id": "eat", "name": "Dining", "parentId": "food"],
            ["id": "cafe", "name": "Coffee", "parentId": "eat"],
            ["id": "buy", "name": "Groceries", "parentId": "food"],
            ["id": "bus", "name": "Transport"],
        ]
        data["accounts"] = [
            ["id": "a", "name": "Checking", "kind": "cash", "currency": "USD", "date": "2028-01-01", "balance": 90000],
            ["id": "b", "name": "Savings", "kind": "cash", "currency": "USD", "date": "2028-01-01", "balance": 90000],
        ]
        return data
    }

    private func draft(_ data: JSON, category: String, row: JSON = .null, rule: JSON = .null) throws -> LimitDraft {
        var draft = LimitDraft(data: data, start: feb.string, row: row, rule: rule, category: category)
        let owners = try engine.call("limitOwners", [data, feb, "2028-03-01", feb, row])
        try draft.refresh(owners: owners, evaluate: engine.call)
        return draft
    }

    private func item(_ draft: LimitDraft, _ id: String) throws -> LimitDraft.Choice {
        try XCTUnwrap(draft.choices.first { $0.id == id })
    }

    func testOverlappingAssignmentsPreviewAndApply() throws {
        var data = try household()
        data["targets"] = [
            ["categoryId": "food", "from": feb, "amount": 5000, "rollover": true],
            ["categoryId": "eat", "from": feb, "amount": 2000, "rollover": false],
        ]
        data["transactions"] = [
            [
                "id": "t", "accountId": "a", "payee": "Cafe", "date": feb, "type": "expense",
                "categoryId": "eat", "amount": -1000,
            ]
        ]
        let result = try engine.call("summary", [data, feb, feb])
        XCTAssertFalse(result["conflicts"].array.isEmpty)
        let collisions = result["collisions"]
        XCTAssertEqual(collisions.array.count, 1)
        XCTAssertThrowsError(try engine.call("compareAssignments", [data, collisions, ["bus"]]))
        let proposed = try engine.call("compareAssignments", [data, collisions, ["food"]])
        XCTAssertEqual(proposed["changes"][0]["before"]["target"], 7000)
        XCTAssertEqual(proposed["changes"][0]["after"]["remaining"], 4000)
        let resolved = try engine.call("preview", [data, proposed["actions"], feb, feb])["result"]
        XCTAssertTrue(resolved["conflicts"].array.isEmpty)
        XCTAssertEqual(resolved["planned"]["remaining"], 4000)
        XCTAssertEqual(result["planned"]["spent"], 0)
    }

    func testBatchWithFlexibleChildrenAndSingleTotal() throws {
        var data = try household()
        data["transactions"] = [
            [
                "id": "t", "type": "expense", "amount": -50000, "date": feb, "accountId": "a", "payee": "Market",
                "categoryId": "buy",
            ]
        ]
        var form = try draft(data, category: "food")
        try form.select(item(form, "eat"), evaluate: engine.call)
        try form.select(item(form, "bus"), evaluate: engine.call)
        XCTAssertEqual(form.count, 3)
        form.amounts = ["food": "600", "eat": "200", "bus": "75.25"]
        let actions = try form.actions(settings: settings, evaluate: engine.call)
        XCTAssertEqual(actions.array.count, 2)
        XCTAssertEqual(actions[0]["value"]["limits"][0], ["categoryId": "eat", "amount": 20000])
        let report = try engine.call("preview", [data, actions, feb, feb])["result"]
        XCTAssertEqual(report["planned"]["target"], 67525)
        XCTAssertEqual(report["planned"]["spent"], 50000)
        let food = try XCTUnwrap(report["plan"]["budgets"].array.first { $0["categories"][0] == "food" })
        XCTAssertEqual(food["limits"][0]["remaining"], 10000)
        XCTAssertEqual(food["remaining"], 10000)
        try form.selectAll(in: "food", evaluate: engine.call)
        XCTAssertEqual(Set(form.selectedChoices.map(\.id)), ["food", "eat", "bus", "cafe", "buy"])
        XCTAssertThrowsError(try form.actions(settings: settings, evaluate: engine.call))
    }

    func testExistingChildPrefillsAndRolloverCountsOnce() throws {
        var data = try household()
        data["transactions"] = [
            [
                "id": "t", "type": "expense", "amount": -17000, "date": "2028-01-10", "accountId": "a",
                "payee": "Diner", "categoryId": "eat",
            ]
        ]
        let dining: JSON = [
            "kind": "budget",
            "value": [
                "id": "meals", "name": "Dining", "from": "2028-01-01", "categories": ["eat"], "amount": 20000,
                "rollover": true,
            ],
        ]
        data = try engine.call("preview", [data, dining, feb, feb])["data"]
        var form = try draft(data, category: "food")
        XCTAssertEqual(form.absorbed, ["meals"])
        XCTAssertEqual(minorUnits(form.input("eat"), "USD"), 20000)
        XCTAssertTrue(try item(form, "eat").locked)
        form.amounts["food"] = "600"
        let actions = try form.actions(settings: settings, evaluate: engine.call)
        let report = try engine.call("preview", [data, actions, feb, feb])["result"]
        XCTAssertEqual(report["planned"]["available"], 63000)
        XCTAssertEqual(report["plan"]["budgets"][0]["limits"][0]["remaining"], 23000)
        try form.select(item(form, "food"), evaluate: engine.call)
        XCTAssertTrue(form.selectedChoices.isEmpty)
    }

    func testAddingSubcategoryPreservesAccountFilterAndEditingKeepsOwner() throws {
        var data = try household()
        let food: JSON = [
            "kind": "budget",
            "value": [
                "id": "grocery-limit", "name": "Household", "from": "2028-01-01", "categories": ["food"],
                "amount": 40000, "rollover": true, "accounts": ["a"],
            ],
        ]
        data = try engine.call("preview", [data, food, feb, feb])["data"]
        var form = try draft(data, category: "eat")
        XCTAssertFalse(form.applied)
        XCTAssertTrue(try item(form, "food").locked)
        form.amounts["eat"] = "120"
        let actions = try form.actions(settings: settings, evaluate: engine.call)
        XCTAssertEqual(actions[0]["value"]["accounts"], ["a"])
        XCTAssertEqual(actions[0]["value"]["id"], "grocery-limit")
        let preview = try engine.call("preview", [data, actions, feb, feb])
        let row = preview["result"]["plan"]["budgets"][0]
        let rule = preview["result"]["targets"]["grocery-limit"]
        var edit = try draft(preview["data"], category: "", row: row, rule: rule)
        XCTAssertTrue(try item(edit, "food").locked)
        XCTAssertFalse(edit.choices.contains { $0.id == "bus" })
        XCTAssertEqual(minorUnits(edit.input("eat"), "USD"), 12000)
        try edit.select(item(edit, "eat"), evaluate: engine.call)
        let revised = try edit.actions(settings: settings, evaluate: engine.call)
        XCTAssertTrue(revised[0]["value"]["limits"].isNull)
        XCTAssertEqual(revised[0]["value"]["id"], "grocery-limit")
    }

    func testDeadlineRangeAndBlockedBranches() throws {
        var form = try draft(household(), category: "food")
        form.amounts["food"] = "0"
        var values: JSON = ["strategy": "balance", "rollover": true, "from": feb]
        for day: JSON in ["", "2028-02-30", "2028-01-31"] {
            values["by"] = day
            XCTAssertThrowsError(try form.actions(settings: values, evaluate: engine.call))
        }
        for day: JSON in [feb, "2028-02-29"] {
            values["by"] = day
            XCTAssertNoThrow(try form.actions(settings: values, evaluate: engine.call))
        }
        try form.refresh(owners: ["eat": "Meals envelope"], evaluate: engine.call)
        XCTAssertFalse(try item(form, "food").selectable)
        XCTAssertFalse(try item(form, "cafe").selectable)
        XCTAssertTrue(try item(form, "buy").selectable)
        XCTAssertThrowsError(try form.actions(settings: settings, evaluate: engine.call))
    }
}
