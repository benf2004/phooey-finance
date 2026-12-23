import Foundation
import SwiftUI

struct PlanProjects: View {
    @Environment(BudgetStore.self) private var store
    @State private var add = false

    var body: some View {
        List {
            Section {
                ForEach(store.data["projects"].array) { project in
                    NavigationLink {
                        ProjectDetail(id: project.id)
                    } label: {
                        let left = store.result["projectStats"][project.id]["left"].int
                        VStack(alignment: .leading, spacing: 6) {
                            Text(project.planName).font(.headline)
                            Text(
                                "\(store.money(abs(left))) \(left < 0 ? "over budget" : "left") · From \(dayLabel(project["start"].string))"
                            )
                            .foregroundStyle(.secondary).font(.subheadline)
                        }
                    }
                }
                if store.canEdit {
                    Button("New Project", systemImage: "plus.circle") { add = true }.disabled(!store.planWritable)
                }
            } footer: {
                Text(
                    "Follow spending across periods, from a home renovation to a trip. A project can include specific transactions and purchases that match a phrase."
                )
            }
        }
        .navigationTitle("Projects")
        .sheet(isPresented: $add) { TrackerEditor(store: store, goal: false) }
    }
}

private struct ProjectDetail: View {
    @Environment(BudgetStore.self) private var store
    @State private var edit = false
    let id: String
    var body: some View {
        let record = store.data["projects"].array.first { $0.id == id }
        let summary = store.result["projectStats"][id]
        List {
            if let record {
                Section {
                    PlanValue("Limit", record["limit"].int)
                    PlanValue("Spent", summary["spent"].int)
                    PlanValue("Remaining", summary["left"].int).fontWeight(.semibold)
                    LabeledContent("From", value: dayLabel(record["start"].string))
                    if !record["end"].isNull { LabeledContent("Through", value: dayLabel(record["end"].string)) }
                    if !record["match"].string.isEmpty { LabeledContent("Match", value: record["match"].string) }
                }
                if !summary["lines"].array.isEmpty {
                    Section("Category limits") {
                        ForEach(summary["lines"].array, id: \.self) { row in
                            DisclosureGroup(store.planCategoryLabel(row["categoryId"].string)) {
                                PlanValue("Limit", row["limit"].int)
                                PlanValue("Spent", row["spent"].int)
                                PlanValue("Remaining", row["left"].int)
                            }
                        }
                    }
                }
                if store.canEdit {
                    Section {
                        Button("Edit Project", systemImage: "pencil") { edit = true }.disabled(!store.planWritable)
                        PlanCommand(
                            "Delete Project", "trash",
                            ["kind": "removePlanning", "entity": "projects", "id": record["id"]],
                            message: "Delete this project? Purchases stay in the register.", destructive: true,
                            close: true)
                    }
                }
                Section("Purchases") {
                    ForEach(summary["entries"].array) { tx in
                        NavigationLink {
                            TransactionDetail(entry: tx)
                        } label: {
                            TransactionRow(entry: tx)
                        }
                    }
                }
            } else {
                ContentUnavailableView("Project Removed", systemImage: "folder.badge.minus")
            }
        }
        .navigationTitle(record?.planName ?? "Project")
        .sheet(isPresented: $edit) { TrackerEditor(store: store, goal: false, record: record) }
    }
}

struct GoalDetail: View {
    @Environment(BudgetStore.self) private var store
    @State private var edit = false
    let id: String

    private func scenario(_ goal: JSON) throws -> JSON {
        let accounts = store.data["accounts"].array.filter {
            !$0["excluded"].bool && $0["currency"].string == store.currency
        }
        let ids = Set(accounts.map(\.id))
        let posted = store.data["transactions"].array.filter {
            !$0["pending"].bool && $0["date"].string <= store.today && ids.contains($0["accountId"].string)
        }
        let balances = try store.evaluate(
            "balancesAt", [store.data, .array(accounts), .array(posted), .string(store.today), .string(store.currency)])[
                "balances"]
        return try store.evaluate("goalScenario", [store.data, balances, goal, .string(store.today)])
    }

    var body: some View {
        let record = store.data["goals"].array.first { $0.id == id }
        List {
            if let record {
                Section {
                    PlanValue("Goal", record["target"].int)
                    PlanValue("Contribution per period", record["contribution"].int)
                    if !record["due"].isNull { LabeledContent("Deadline", value: dayLabel(record["due"].string)) }
                }
                if let stats = try? scenario(record), !stats["balance"].isNull {
                    Section("Projection") {
                        PlanValue("Current balance", stats["balance"].int)
                        PlanValue("Still needed", stats["needed"].int)
                        if !stats["required"].isNull { PlanValue("Needed per period", stats["required"].int) }
                        if !stats["finish"].isNull {
                            LabeledContent("Estimated finish", value: dayLabel(stats["finish"].string))
                        }
                    }
                } else {
                    Text("A current balance is needed to calculate progress.")
                }
                if store.canEdit {
                    Button("Edit Goal", systemImage: "pencil") { edit = true }.disabled(!store.planWritable)
                    PlanCommand(
                        "Delete Goal", "trash", ["kind": "removePlanning", "entity": "goals", "id": record["id"]],
                        message: "Delete this goal? Transactions stay in the register.", destructive: true, close: true)
                }
            }
        }.navigationTitle(record?.planName ?? "Savings Goal")
            .sheet(isPresented: $edit) { TrackerEditor(store: store, goal: true, record: record) }
    }
}

struct TrackerEditor: View {
    @Environment(BudgetStore.self) private var store
    let goal: Bool
    let id: String
    @State private var name: String
    @State private var match: String
    @State private var limit: String
    @State private var start: String
    @State private var end: String
    @State private var bounded: Bool
    @State private var account: String
    @State private var balance: String
    @State private var contribution: String
    @State private var entries: Set<String>
    @State private var amounts: [String: String]
    @State private var search = ""

    init(store: BudgetStore, goal: Bool, record: JSON? = nil) {
        let row = record ?? .null
        self.goal = goal
        self.id = record?.id ?? newID()
        let last = row[goal ? "due" : "end"]
        _name = State(initialValue: row.planName)
        _match = State(initialValue: row["match"].string)
        _limit = State(initialValue: row.isNull ? "" : moneyText(row[goal ? "target" : "limit"].int, store.currency))
        _start = State(initialValue: row.planText("start", or: store.planStart))
        _end = State(initialValue: last.isNull ? store.today : last.string)
        _bounded = State(initialValue: !last.isNull)
        _account = State(initialValue: row["accountId"].string)
        _balance = State(initialValue: moneyText(row["balance"].int, store.currency))
        _contribution = State(initialValue: moneyText(row["contribution"].int, store.currency))
        _entries = State(initialValue: Set(row["entries"].array.map(\.string)))
        var values: [String: String] = [:]
        for line in row["lines"].array {
            values[line["categoryId"].string] = moneyText(line["limit"].int, store.currency)
        }
        _amounts = State(initialValue: values)
    }

    private func action() throws -> JSON {
        var item: JSON = [
            "id": .string(id), "name": .string(name), "entries": .array(entries.sorted().map(JSON.string)),
        ]
        if goal {
            item["target"] = .int(try planAmount(limit, store.currency))
            item["balance"] = .int(try planAmount(balance, store.currency, zero: true))
            item["contribution"] = .int(try planAmount(contribution, store.currency, zero: true))
            item.planSet("accountId", account)
            if bounded { item["due"] = .string(end) }
            return ["kind": "goal", "value": item]
        }
        item["limit"] = .int(try planAmount(limit, store.currency, zero: true))
        item["start"] = .string(start)
        if bounded { item["end"] = .string(end) }
        item["match"] = .string(match)
        item["lines"] = .array(
            try amounts.keys.sorted().compactMap { key -> JSON? in
                guard let text = amounts[key], !text.isEmpty else { return nil }
                return ["categoryId": .string(key), "limit": .int(try planAmount(text, store.currency, zero: true))]
            })
        return ["kind": "project", "value": item]
    }

    private var matches: [JSON] {
        let valid = Set(store.planAccounts.map(\.id))
        return store.data["transactions"].array.filter {
            let label = $0.planText("payee", or: "Transaction")
            return
                (entries.contains($0.id)
                || (valid.contains($0["accountId"].string) && !$0["pending"].bool && !$0["excluded"].bool
                    && (goal || $0["type"] == "expense")))
                && (search.isEmpty || label.localizedCaseInsensitiveContains(search))
        }.sorted { $0["date"].string > $1["date"].string }
    }

    var body: some View {
        PlanForm(goal ? "Savings Goal" : "Project", action: action) {
            Section {
                TextField("Name", text: $name)
                PlanMoney(goal ? "Goal" : "Limit", $limit)
                if !goal { PlanDate("Start", $start) }
                Toggle("Set an end date", isOn: $bounded)
                if bounded { PlanDate(goal ? "Due" : "Through", $end) }
            }
            if goal {
                Section {
                    PlanMoney("Contribution per period", $contribution)
                    Picker("Balance", selection: $account) {
                        Text("Enter manually").tag("")
                        ForEach(store.planAccounts) { Text($0.planName).tag($0.id) }
                    }
                    if account.isEmpty { PlanMoney("Opening amount", $balance) }
                }
            } else {
                Section {
                    TextField("Match phrase", text: $match)
                    NavigationLink("Category Limits") {
                        Form {
                            ForEach(store.data["categories"].array) { c in
                                PlanMoney(store.planCategoryLabel(c.id), $amounts.planValue(c.id))
                            }
                        }.navigationTitle("Category Limits")
                    }
                } footer: {
                    Text("Match a phrase in a payee, note or tag. Leave it blank to select purchases individually.")
                }
            }
            if !goal || account.isEmpty {
                NavigationLink("Transactions (\(entries.count))") {
                    List(matches) { tx in
                        let label =
                            "\(tx.planText("payee", or: "Transaction")) · \(store.money(tx["amount"].int)) · \(dayLabel(tx["date"].string))"
                        PlanSetChoice(title: label, id: tx.id, selected: $entries)
                    }.navigationTitle("Transactions").searchable(text: $search)
                }
            }
        }
    }
}
