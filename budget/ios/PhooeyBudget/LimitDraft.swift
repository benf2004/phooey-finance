import Foundation
import SwiftUI

/// Keep explicit selections separate from the ones brought in by the shared period rules.
/// Removing a parent should bring back exactly the choices and amounts the user entered.
struct LimitDraft {
    struct Choice: Identifiable {
        var category: JSON
        var path: [String]
        var ancestors: [String]
        var id: String { category.id }
        var name: String { category.planName }
        var label: String { path.joined(separator: " › ") }
        var owner: String?
        var selected: Bool
        var locked: Bool
        var hint: String
        var selectable: Bool { owner == nil && !locked }
    }

    let id: String
    let row: JSON
    let start: String
    let currency: String
    let existingRoot: String
    private let context: JSON
    private let base: [JSON]
    private(set) var added: [JSON] = []
    private(set) var picked: [String]
    private(set) var selection: JSON = .null
    private(set) var choices: [Choice] = []
    private var owners: JSON = .null
    var amounts: [String: String] = [:]
    var name: String
    var sharedAmount: String

    var editing: Bool { !row.isNull }
    var shared: Bool { row["categories"].array.count > 1 }
    var catalog: [JSON] { base + added }
    var selectedChoices: [Choice] { choices.filter(\.selected) }
    var applied: Bool { editing || selection["groups"].array.contains { $0["rule"].isNull } }
    var reusing: Bool { !editing && selection["groups"].array.contains { !$0["rule"].isNull } }
    var absorbed: Set<String> { Set(selection["groups"].array.flatMap { $0["absorb"].array.map(\.string) }) }
    var count: Int { shared ? 1 : selection["selected"].array.count }

    init(data: JSON, start: String, row: JSON = .null, rule: JSON = .null, category: String = "") {
        self.row = row
        self.start = start
        currency = data["settings"]["currency"].string
        id = row.isNull ? newID() : row.planLimitID
        name = row.planName
        base = data["categories"].array
        // Draft selection does not depend on the transaction history. Send only
        // the fields used by limitSelection and limitActions while choosing rows.
        context = .object(data.object.filter { ["settings", "targets", "overrides", "budgets"].contains($0.key) })
        let roots = row["categories"].array.map(\.string)
        existingRoot = roots.count == 1 ? roots[0] : ""
        picked =
            row.isNull
            ? (category.isEmpty ? [] : [category]) : roots + rule["limits"].array.map { $0["categoryId"].string }
        let value = rule.isNull ? row["target"] : rule["amount"]
        sharedAmount = value.isNull ? "" : moneyText(value.int, currency)
        if rule.isNull && !existingRoot.isEmpty { amounts[existingRoot] = sharedAmount }
    }

    func input(_ category: String) -> String {
        if let value = amounts[category] { return value }
        let fallback = selection["defaults"][category].string
        guard let units = minorUnits(fallback, currency) else { return "" }
        return moneyText(units, currency)
    }

    typealias Evaluate = (String, [JSON]) throws -> JSON

    @MainActor mutating func load(_ store: BudgetStore) throws {
        let period = store.result["period"]
        let taken = try store.evaluate(
            "limitOwners", [store.data, period["start"], period["end"], .string(store.today), row])
        try refresh(owners: taken, evaluate: store.evaluate)
    }

    private var arguments: [JSON] {
        [context, .array(catalog), .string(start), .array(picked.map(JSON.string)), .string(existingRoot)]
    }

    mutating func refresh(owners: JSON, evaluate: Evaluate) throws {
        self.owners = owners
        selection = try evaluate("limitSelection", arguments)
        choices = options()
    }

    func children(of id: String) -> [String] {
        choices.compactMap { $0.ancestors.contains(id) && !$0.selected && $0.selectable ? $0.id : nil }
    }

    mutating func select(_ choice: Choice, evaluate: Evaluate) throws {
        guard choice.selectable else { return }
        if choice.selected {
            picked.removeAll { $0 == choice.id }
        } else {
            if shared {
                let children = Set(choices.filter { $0.ancestors.contains(choice.id) }.map(\.id))
                picked.removeAll { children.contains($0) }
            }
            picked.append(choice.id)
        }
        try refresh(owners: owners, evaluate: evaluate)
    }

    mutating func selectAll(in id: String, evaluate: Evaluate) throws {
        picked += children(of: id)
        try refresh(owners: owners, evaluate: evaluate)
    }

    mutating func add(_ category: JSON, evaluate: Evaluate) throws {
        added.append(category)
        picked.append(category.id)
        try refresh(owners: owners, evaluate: evaluate)
    }

    mutating func addStarters(evaluate: Evaluate) throws {
        guard catalog.isEmpty else { return }
        added = try evaluate("starterCategories", []).array
        try refresh(owners: owners, evaluate: evaluate)
    }

    private func options() -> [Choice] {
        let byID = Dictionary(catalog.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let selected = shared ? Set(picked) : Set(selection["selected"].array.map(\.string))
        let explicit = Set(picked)
        var parents: [String: [String]] = [:]
        var blocked = owners.object.mapValues(\.string)
        for c in catalog {
            var branch: [String] = []
            var p = c.planParent(start)
            while !p.isEmpty, branch.count < 3, let ancestor = byID[p] {
                branch.append(p)
                p = ancestor.planParent(start)
            }
            parents[c.id] = branch
            // A shared limit or envelope on a descendant also blocks its ancestors.
            if let owner = owners.object[c.id]?.string {
                for id in branch where blocked[id] == nil { blocked[id] = owner }
            }
        }
        var rows: [Choice] = []
        let ordered = catalog.enumerated().sorted {
            let a = $0.element["position"].isNull ? $0.offset : $0.element["position"].int
            let b = $1.element["position"].isNull ? $1.offset : $1.element["position"].int
            return a < b
        }.map(\.element)
        let children = Dictionary(grouping: ordered) { parents[$0.id]?.first ?? "" }
        func addBranch(_ root: String, depth: Int) {
            guard depth < 3 else { return }
            for c in children[root] ?? [] {
                let branch = parents[c.id] ?? []
                let checked = selected.contains(c.id)
                if (!c["archived"].bool || checked)
                    && (existingRoot.isEmpty || c.id == existingRoot || branch.contains(existingRoot))
                {
                    let parent = selection["within"][c.id].string
                    let prior = !selection["defaults"][c.id].isNull
                    let inherited = shared ? branch.first(where: selected.contains) : nil
                    let locked =
                        shared
                        ? inherited != nil
                        : c.id == existingRoot
                            || (checked
                                && (!explicit.contains(c.id) || (!editing && prior && explicit.contains(parent))))
                    let owner = blocked[c.id] ?? branch.compactMap { owners.object[$0]?.string }.first
                    var detail = ""
                    if let owner {
                        detail = "In \(owner)"
                    } else if let inherited {
                        detail = "Included in \(byID[inherited]?.planName ?? "")"
                    } else if let name = byID[parent]?.planName {
                        detail = "Within \(name)"
                    }
                    let path = branch.reversed().compactMap { byID[$0]?.planName } + [c.planName]
                    rows.append(
                        Choice(
                            category: c, path: path, ancestors: branch, owner: owner, selected: checked, locked: locked,
                            hint: detail))
                }
                addBranch(c.id, depth: depth + 1)
            }
        }
        addBranch("", depth: 0)
        return rows
    }

    static func validDate(_ day: String, from start: String) -> Bool {
        day.count == 10 && day >= start && isoDay(dayDate(day)) == day
    }

    var changes: JSON {
        [
            .array(picked.map(JSON.string)), .array(added), .object(amounts.mapValues(JSON.string)), .string(name),
            .string(sharedAmount),
        ]
    }

    func actions(settings: JSON, evaluate: Evaluate) throws -> JSON {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !picked.isEmpty else { throw BudgetFailure("Select at least one category.") }
        guard !editing || (!title.isEmpty && title.count <= 100) else {
            throw BudgetFailure("Enter a limit name up to 100 characters long.")
        }
        if applied && settings["strategy"] == "balance" && !Self.validDate(settings["by"].string, from: start) {
            throw BudgetFailure("Choose a deadline on or after \(dayLabel(start)).")
        }
        if applied && !settings["snooze"].isNull && !Self.validDate(settings["snooze"].string, from: start) {
            throw BudgetFailure("Choose a date on or after \(dayLabel(start)) to resume.")
        }
        let selected = Set(selectedChoices.map(\.id))
        guard selected.isSuperset(of: picked) && (shared || selected.count == count) else {
            throw BudgetFailure("Review the selected categories before saving.")
        }
        if let blocked = selectedChoices.first(where: { $0.owner != nil }) {
            throw BudgetFailure("\(blocked.name) already belongs to \(blocked.owner ?? "another limit").")
        }
        // Save selected additions with their parent records in the same revision.
        let needed = Set(selectedChoices.flatMap { [$0.id] + $0.ancestors })
        var actions: [JSON] = added.filter { needed.contains($0.id) }.map {
            ["kind": "category", "value": $0, "effective": .string(start)]
        }
        if shared {
            var value = settings
            value["id"] = .string(id)
            value["categories"] = .array(picked.map(JSON.string))
            value["name"] = .string(title)
            value["amount"] = .int(try planAmount(sharedAmount, currency, zero: true))
            actions.append(["kind": "budget", "value": value])
        } else {
            var inputs = [String: JSON]()
            for option in selectedChoices {
                guard let amount = minorUnits(input(option.id), currency), amount >= 0 else {
                    throw BudgetFailure("Enter a limit of zero or more for \(option.name).")
                }
                // Convert locale-aware text to the exact decimal format used by the shared validator.
                inputs[option.id] = .string(NSDecimalNumber(decimal: units(amount, currency)).stringValue)
            }
            let args = arguments + [.object(inputs), .string(id), settings, .string(title)]
            let limits = try evaluate("limitActions", args).array
            guard !limits.isEmpty else { throw BudgetFailure("Select at least one category.") }
            actions += limits
        }
        return .array(actions)
    }
}
