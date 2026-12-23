import Foundation
import SwiftUI

struct PlanEnvelopes: View {
    @Environment(BudgetStore.self) private var store
    @State private var add = false
    @State private var setup = false
    @State private var review: JSON?
    @State private var convert: JSON?
    @State private var newGoal = false
    private var summary: JSON { store.result["envelope"] }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading) {
                    Text("Available to set aside").font(.subheadline).foregroundStyle(.secondary)
                    Text(store.money(summary["available"].int))
                        .font(.system(.largeTitle, design: .rounded, weight: .bold)).monospacedDigit()
                }
                DisclosureGroup("How this is calculated") {
                    PlanValue("Cash", summary["cash"].int)
                    PlanValue("In envelopes", -summary["held"].int)
                    PlanValue("Bills", -summary["bills"].int)
                    PlanValue("Card payments", -summary["cards"].int)
                    if summary["shortfall"].int > 0 {
                        PlanValue("Shortfall", summary["shortfall"].int).foregroundStyle(.red)
                    }
                    ForEach(summary["payments"].array, id: \.self) { payment in
                        PlanValue("\(payment.planName) · \(dayLabel(payment["date"].string))", payment["amount"].int)
                            .font(.subheadline)
                    }
                }
                ForEach(summary["issues"].array, id: \.self) { issue in
                    Label(issue.string, systemImage: "exclamationmark.circle").font(.subheadline)
                }
                if store.canEdit {
                    Button("Funding Accounts", systemImage: "building.columns") { setup = true }.disabled(
                        !store.planWritable)
                }
            } footer: {
                Text(
                    "Based on today’s cash, including upcoming payments through \(dayLabel(summary["through"].string)). Setting money aside leaves bank balances unchanged."
                )
            }
            if !summary["reviews"].array.isEmpty {
                Section("Review funding") {
                    ForEach(summary["reviews"].array) { item in
                        Button {
                            review = item
                        } label: {
                            VStack(alignment: .leading) {
                                Text("Review \(dayLabel(item["date"].string))")
                                Text(item.planText("reason", or: "Confirm each contribution.")).font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }.disabled(!store.planWritable)
                    }
                }
            }
            envelopeRows(false)
            if !summary["trackers"].array.isEmpty || store.canEdit { goals }
            envelopeRows(true)
        }
        .navigationTitle("Savings")
        .sheet(isPresented: $setup) { PlanConfiguration(store: store, funding: true) }
        .sheet(isPresented: $add) { EnvelopeEditor(store: store) }
        .sheet(item: $review) { FundingReview(store: store, review: $0) }
        .sheet(item: $convert) { EnvelopeEditor(store: store, goal: $0) }
        .sheet(isPresented: $newGoal) { TrackerEditor(store: store, goal: true) }
    }

    @ViewBuilder private func envelopeRows(_ archived: Bool) -> some View {
        let rows = summary["rows"].array.filter { $0["archived"].bool == archived }
        if !archived || !rows.isEmpty {
            Section(archived ? "Archived" : "Envelopes") {
                ForEach(rows) { row in
                    NavigationLink {
                        EnvelopeDetail(id: row.id)
                    } label: {
                        VStack(alignment: .leading, spacing: 7) {
                            HStack {
                                CategoryIcon(category: store.category(row["categories"][0].string))
                                Text(row.planName).font(.headline)
                            }
                            ProgressView(value: min(1, Double(row["balance"].int) / Double(max(1, row["target"].int))))
                            Text("\(store.money(row["balance"].int)) of \(store.money(row["target"].int))")
                                .font(.subheadline).foregroundStyle(.secondary)
                        }.padding(.vertical, 4)
                    }
                }
                if !archived && store.canEdit {
                    Button("Add Envelope", systemImage: "plus.circle") { add = true }.disabled(!store.planWritable)
                }
            }
        }
    }

    private var goals: some View {
        Section {
            ForEach(summary["trackers"].array) { goal in
                DisclosureGroup(goal.planName) {
                    if !goal["progress"].isNull { PlanValue("Progress", goal["progress"].int) }
                    PlanValue("Goal", goal["target"].int)
                    if goal["skipped"].bool {
                        Text("Kept for reference").foregroundStyle(.secondary)
                    } else {
                        NavigationLink("Goal Details") { GoalDetail(id: goal.id) }
                        if store.canEdit {
                            Button("Convert to Envelope") { convert = goal }.disabled(!store.planWritable)
                            PlanCommand(
                                "Keep in History", "archivebox", ["kind": "skipGoal", "id": goal["id"]],
                                message:
                                    "Keep this progress for reference without reserving cash. The goal becomes read-only."
                            )
                        }
                    }
                }
            }
            if store.canEdit {
                Button("Add Savings Goal", systemImage: "plus.circle") { newGoal = true }.disabled(!store.planWritable)
            }
        } header: {
            Text("Savings goals")
        } footer: {
            Text("Goals track progress. Convert a goal to an envelope to set aside cash.")
        }
    }
}

private struct EnvelopeEditor: View {
    @Environment(BudgetStore.self) private var store
    let old: JSON?
    let goal: JSON?
    let id: String
    @State private var name: String
    @State private var target: String
    @State private var from: String
    @State private var due: String
    @State private var hasDue: Bool
    @State private var amount: String
    @State private var automatic: Bool
    @State private var cadence: PlanCadence
    @State private var opening = ""
    @State private var selected: Set<String>
    @State private var extras: [JSON] = []
    @State private var accounts: Set<String> = []
    @State private var days = 30
    @State private var reviewed = false

    init(store: BudgetStore, envelope: JSON? = nil, goal: JSON? = nil) {
        old = envelope
        self.goal = goal
        id = envelope?.id ?? newID()
        let base = envelope ?? goal ?? .null
        _name = State(initialValue: base.planName)
        _target = State(initialValue: base.isNull ? "" : moneyText(base["target"].int, store.currency))
        _from = State(initialValue: base.planText("from", or: store.today))
        _due = State(initialValue: base.planText("due", or: store.today))
        _hasDue = State(initialValue: !base["due"].isNull)
        _amount = State(
            initialValue: base["contribution"].int > 0 ? moneyText(base["contribution"].int, store.currency) : "")
        _automatic = State(initialValue: !base["schedule"].isNull)
        _cadence = State(initialValue: PlanCadence(base["schedule"], store.today))
        _selected = State(initialValue: Set(base["categories"].array.map(\.string)))
    }

    private var needsFunding: Bool { store.data["funding"][0]["accounts"].array.isEmpty }
    private func action() throws -> JSON {
        guard !selected.isEmpty else { throw BudgetFailure("Choose the categories this envelope covers.") }
        var actions: [JSON] = []
        if needsFunding {
            guard !accounts.isEmpty else { throw BudgetFailure("Select a funding account.") }
            actions.append([
                "kind": "funding",
                "value": [
                    "id": "household", "accounts": .array(accounts.sorted().map(JSON.string)), "days": .int(days),
                ],
            ])
        }
        for category in extras where selected.contains(category.id) {
            actions.append(["kind": "category", "value": category])
        }
        var value: JSON = [
            "name": .string(name), "id": .string(id), "from": .string(from),
            "target": .int(try planAmount(target, store.currency)),
            "categories": .array(selected.sorted().map(JSON.string)),
        ]
        if !((old ?? .null)["goalId"].isNull) { value["goalId"] = old?["goalId"] ?? .null }
        if let goal {
            guard reviewed else { throw BudgetFailure("Confirm the opening amount before converting the goal.") }
            value["goalId"] = goal["id"]
        }
        if hasDue { value["due"] = .string(due) }
        if automatic {
            value["contribution"] = .int(try planAmount(amount, store.currency))
            value["schedule"] = cadence.value()
        }
        let initial = opening.isEmpty ? 0 : try planAmount(opening, store.currency, zero: true)
        actions.append(["kind": "envelope", "value": value, "opening": .int(initial)])
        return .array(actions)
    }

    var body: some View {
        PlanForm(old == nil ? "New Envelope" : "Edit Envelope", action: action) {
            Section {
                TextField("Envelope name", text: $name)
                PlanMoney("Goal", $target)
                if old == nil { PlanDate("Start", $from) }
                Toggle("Deadline", isOn: $hasDue)
                if hasDue { PlanDate("Due", $due) }
            }
            PlanCategories(selected: $selected, extras: $extras, owner: id)
            if needsFunding {
                Section("Funding accounts") {
                    ForEach(store.planAccounts.filter { $0["kind"] == "cash" }) {
                        PlanSetChoice(title: $0.planName, id: $0.id, selected: $accounts)
                    }
                    Stepper("Protect \(days) days", value: $days, in: 1...366)
                }
            }
            if old == nil {
                Section {
                    if let goal, !goal["progress"].isNull { PlanValue("Prior progress", goal["progress"].int) }
                    PlanMoney("Set aside now", $opening)
                        .onChange(of: opening) { _, _ in reviewed = false }
                    if goal != nil { Toggle("Confirm opening amount", isOn: $reviewed) }
                } footer: {
                    Text(
                        "Leave blank to start at zero. Existing progress is kept as a reference and is never reserved automatically."
                    )
                }
            }
            Section {
                Toggle("Automatic contributions", isOn: $automatic)
                if automatic {
                    PlanMoney("Contribution", $amount)
                    PlanCadenceFields(schedule: $cadence)
                }
            }
        }
    }
}

private struct EnvelopeDetail: View {
    @Environment(BudgetStore.self) private var store
    let id: String
    @State private var editing = false
    @State private var allocation: JSON?
    private var row: JSON? { store.result["envelope"]["rows"].array.first { $0.id == id } }
    private var original: JSON? { store.data["envelopes"].array.first { $0.id == id } }

    var body: some View {
        List {
            if let row, let original {
                Section {
                    PlanValue("Set aside", row["funded"].int)
                    PlanValue("Spent", row["spent"].int)
                    PlanValue("Balance", row["balance"].int).fontWeight(.semibold)
                    PlanValue("Still needed", row["needed"].int)
                    if row["uncovered"].int > 0 { PlanValue("Uncovered", row["uncovered"].int).foregroundStyle(.red) }
                    if let date = row["due"].objectDate { LabeledContent("Deadline", value: dayLabel(date)) }
                    if let date = row["next"].objectDate {
                        PlanValue("Next on \(dayLabel(date))", row["contribution"].int)
                    }
                }
                if store.canEdit && !row["archived"].bool {
                    Section {
                        Button("Contribute", systemImage: "plus.circle") { allocation = ["id": "new"] }
                        Button("Edit Envelope", systemImage: "pencil") { editing = true }
                        if row["balance"].int == 0 {
                            PlanCommand(
                                "Archive Envelope", "archivebox", ["kind": "envelope", "value": archived(original)],
                                message: "Keep the envelope in history and stop future contributions.")
                        }
                    }.disabled(!store.planWritable)
                }
                history(row)
                if let purchases = store.result["plan"]["envelopes"].array.first(where: {
                    $0["envelopeId"].string == id
                }) {
                    PlanPurchases(row: purchases)
                }
                Section("Categories") {
                    ForEach(row["categories"].array, id: \.self) { Text(store.planCategoryLabel($0.string)) }
                }
            }
        }
        .navigationTitle(row?.planName ?? "Envelope")
        .sheet(isPresented: $editing) { EnvelopeEditor(store: store, envelope: original) }
        .sheet(item: $allocation) { item in
            if let row { ContributionEditor(envelope: row, item: item["source"].isNull ? nil : item) }
        }
    }

    private func archived(_ old: JSON) -> JSON {
        var next = old
        next["archived"] = true
        return next
    }

    private func history(_ row: JSON) -> some View {
        let items = store.data["allocations"].array.filter { $0["envelopeId"].string == id }
        return Section {
            ForEach(items.reversed()) { item in
                let label = "\(dayLabel(item["date"].string)) · \(item["source"].string)"
                if item["source"] != "adjustment" && store.canEdit && !row["archived"].bool {
                    Button {
                        allocation = item
                    } label: {
                        PlanValue(label, item["amount"].int)
                    }.disabled(!store.planWritable)
                } else {
                    PlanValue(label, item["amount"].int)
                }
            }
            if items.isEmpty { Text("No contributions yet.").foregroundStyle(.secondary) }
        } header: {
            Text("Contributions")
        } footer: {
            if store.canEdit && !items.isEmpty && !row["archived"].bool {
                Text("Choose an original contribution to correct it or release unused funds.")
            }
        }
    }
}

extension JSON {
    fileprivate var objectDate: String? { string.isEmpty ? nil : string }
}

private struct ContributionEditor: View {
    @Environment(BudgetStore.self) private var store
    let envelope: JSON
    let item: JSON?
    @State private var amount = ""
    @State private var release = false

    private var corrected: Int {
        guard let item else { return 0 }
        return store.data["allocations"].array.filter { $0["adjusts"].string == item.id }.reduce(item["amount"].int) {
            $0 + $1["amount"].int
        }
    }

    var body: some View {
        PlanForm(
            item == nil ? "Contribute" : "Adjust Contribution",
            action: {
                let n = try planAmount(amount, store.currency)
                var command: JSON = [
                    "kind": "allocate", "id": .string(newID()), "envelopeId": envelope["id"],
                    "amount": .int(release ? -n : n),
                ]
                if let item { command["adjusts"] = item["id"] }
                return command
            }
        ) {
            if item != nil {
                Picker("Adjustment", selection: $release) {
                    Text("Add").tag(false)
                    Text("Release").tag(true)
                }.pickerStyle(.segmented)
                PlanValue("Corrected amount", corrected)
            }
            PlanValue(
                release ? "Releasable" : "Available",
                release ? min(envelope["balance"].int, corrected) : store.result["envelope"]["available"].int)
            PlanMoney(release ? "Release" : "Set aside", $amount)
            Text("This changes the amount held in \(envelope.planName). It won’t transfer cash between bank accounts.")
                .foregroundStyle(.secondary)
        }
    }
}

private struct FundingReview: View {
    @Environment(BudgetStore.self) private var store
    let review: JSON
    @State private var values: [String: String]

    init(store: BudgetStore, review: JSON) {
        self.review = review
        var draft: [String: String] = [:]
        for row in review["items"].array {
            draft[row["envelopeId"].string] = moneyText(row["suggested"].int, store.currency)
        }
        _values = State(initialValue: draft)
    }

    private func action() throws -> JSON {
        let items: [JSON] = try review["items"].array.map { row in
            let amount = try planAmount(values[row["envelopeId"].string] ?? "", store.currency, zero: true)
            guard amount <= row["requested"].int else {
                throw BudgetFailure("Reduce the contribution to the requested amount or less.")
            }
            return ["envelopeId": row["envelopeId"], "amount": .int(amount)]
        }
        return ["kind": "reviewFunding", "id": review["id"], "items": .array(items)]
    }

    var body: some View {
        PlanForm("Review Funding", saveLabel: "Confirm", action: action) {
            Section {
                PlanValue("Available", store.result["envelope"]["available"].int)
            } footer: {
                Text(
                    "Suggested amounts follow deadline order. Enter zero to skip a contribution. Nothing is reserved until you confirm."
                )
            }
            ForEach(review["items"].array, id: \.self) { row in
                let id = row["envelopeId"].string
                Section(store.planName(id)) {
                    PlanValue("Requested", row["requested"].int)
                    PlanMoney("Approved", $values.planValue(id))
                }
            }
        }
    }
}
