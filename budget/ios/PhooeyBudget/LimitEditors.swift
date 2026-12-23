import Foundation
import SwiftUI

struct LimitEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var draft: LimitDraft
    @State private var showAdjustments: Bool
    @State private var recurring: String
    @State private var cadence: PlanCadence
    @State private var rollover: Bool
    @State private var deficit: Bool
    @State private var strategy: String
    @State private var by: String
    @State private var snooze: Bool
    @State private var until: String
    @State private var specific: Bool
    @State private var accounts: Set<String>
    @State private var cover: String
    @State private var priority: Int
    @State private var preview: Preview?
    @State private var issue: String?

    private struct Preview {
        let key: JSON
        let action: JSON
        let rows: [JSON]
        func total(_ field: String) -> Int { rows.reduce(0) { $0 + $1[field].int } }
        func balance(for category: String) -> JSON? {
            for row in rows {
                if row["categories"][0].string == category { return row }
                if let child = row["limits"].array.first(where: { $0["categoryId"].string == category }) {
                    return child
                }
            }
            return nil
        }
    }

    init(store: BudgetStore, row: JSON? = nil, category: String = "") {
        let rule = store.result["targets"][row?.planLimitID ?? ""]
        _draft = State(
            initialValue: LimitDraft(
                data: store.data, start: store.planStart, row: row ?? .null, rule: rule, category: category))
        let once = rule["once"].bool || (row != nil && rule.isNull)
        _recurring = State(initialValue: once ? "once" : rule["schedule"].isNull ? "period" : "custom")
        _cadence = State(initialValue: PlanCadence(rule["schedule"], store.planStart))
        _rollover = State(initialValue: rule["rollover"].bool)
        _deficit = State(initialValue: rule["deficit"].bool)
        _strategy = State(initialValue: rule.planText("strategy", or: "fixed"))
        let end = store.result["period"]["end"].string
        _by = State(initialValue: max(rule.planText("by", or: shifted(end, by: -1)), store.planStart))
        _snooze = State(initialValue: !rule["snooze"].isNull)
        _until = State(initialValue: max(rule.planText("snooze", or: end), store.planStart))
        _specific = State(initialValue: !rule["accounts"].isNull)
        _accounts = State(initialValue: Set(rule["accounts"].array.map(\.string)))
        _cover = State(initialValue: rule["coverFrom"].string)
        _priority = State(initialValue: rule["priority"].int)
        _showAdjustments = State(initialValue: !rule["snooze"].isNull || !rule["coverFrom"].string.isEmpty)
    }

    private var eligible: [JSON] {
        let allowed = store.result["planAccounts"]
        return store.planAccounts.filter { allowed.isNull || allowed.array.contains($0["id"]) }
    }

    private var settings: JSON {
        let once = recurring == "once"
        var value: JSON = [
            "from": .string(draft.start), "once": .bool(once), "rollover": .bool(!once && rollover),
            "deficit": .bool(!once && rollover && deficit), "priority": .int(priority),
            "strategy": .string(recurring == "period" ? strategy : "fixed"),
        ]
        if recurring == "custom" { value["schedule"] = cadence.value() }
        if recurring == "period" && strategy == "balance" { value["by"] = .string(by) }
        if !once && snooze { value["snooze"] = .string(until) }
        if !once && !cover.isEmpty { value["coverFrom"] = .string(cover) }
        if specific { value["accounts"] = .array(eligible.filter { accounts.contains($0.id) }.map { $0["id"] }) }
        return value
    }

    private var key: JSON { [draft.changes, settings, .bool(draft.selection.isNull), store.data["revision"]] }
    private var current: Preview? { preview?.key == key ? preview : nil }

    private func preparePreview() async {
        guard !draft.selection.isNull else { return }
        let request = key
        issue = nil
        preview = nil
        guard !draft.picked.isEmpty else { return }
        let values = draft.shared ? [draft.sharedAmount] : draft.selectedChoices.map { draft.input($0.id) }
        guard !values.contains(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return }
        do {
            try await Task.sleep(for: .milliseconds(220))
            guard request == key else { return }
            if draft.applied && (eligible.isEmpty || (specific && settings["accounts"].array.isEmpty)) {
                throw BudgetFailure("Choose an included spending account.")
            }
            let action = try draft.actions(settings: settings, evaluate: store.evaluate)
            let ids = Set(action.array.filter { $0["kind"] == "budget" }.map { $0["value"].id })
            let rows = try store.previewPlan(action)["plan"]["budgets"].array.filter { ids.contains($0.planLimitID) }
            guard rows.count == ids.count else { throw BudgetFailure("Review the selected categories before saving.") }
            preview = Preview(key: request, action: action, rows: rows)
        } catch is CancellationError {} catch { issue = error.localizedDescription }
    }

    var body: some View {
        PlanForm(
            draft.editing ? "Edit Limit" : "New Limit",
            saveLabel: draft.count > 1 ? "Save Limits" : "Save Limit", saveDisabled: current == nil,
            action: {
                guard let current else { throw BudgetFailure("Review your amounts before saving.") }
                return current.action
            }
        ) {
            Section {
                if draft.editing {
                    TextField(draft.shared ? "Shared limit name" : "Limit name", text: $draft.name)
                        .accessibilityLabel("Limit name")
                    if draft.shared { PlanMoney("Shared limit", $draft.sharedAmount) }
                }
                NavigationLink {
                    LimitCategoryPicker(draft: draft) { draft = $0 }
                } label: {
                    Label(draft.picked.isEmpty ? "Choose Categories" : "Categories", systemImage: "checklist")
                        .badge(draft.selectedChoices.count)
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("limit.categories")
                .disabled(draft.selection.isNull)
                LabeledContent("Starts", value: dayLabel(draft.start))
            } footer: {
                if draft.shared {
                    Text(draft.selectedChoices.map(\.name).joined(separator: ", "))
                }
            }
            if !draft.shared && !draft.selectedChoices.isEmpty { amounts }
            if draft.row["override"].bool {
                Text("Saving replaces the temporary limit of \(store.money(draft.row["target"].int)) for this period.")
                    .foregroundStyle(Color("SupportingText"))
            }
            if let current { summary(current) }
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .foregroundStyle(Color("OverBudget")).accessibilityLabel("Check limits. \(issue)")
            }
            if draft.applied || draft.picked.isEmpty { options }
        }
        .onAppear {
            if draft.selection.isNull {
                do { try draft.load(store) } catch { issue = error.localizedDescription }
            }
        }
        .task(id: key) { await preparePreview() }
        .presentationSizing(.page)
    }

    private var amounts: some View {
        Section {
            ForEach(draft.selectedChoices) { option in amountRow(option) }
        } header: {
            Text("Limits · \(store.currency)")
        } footer: {
            if !draft.absorbed.isEmpty {
                Text("Existing limits move under their parent this period.")
            }
            if draft.reusing {
                Text("Existing limits keep their schedules and rules.")
            }
        }
    }

    private func amountRow(_ option: LimitDraft.Choice) -> some View {
        let parent = draft.selection["within"][option.id].string
        let depth = option.ancestors.filter { draft.selection["selected"].array.contains(.string($0)) }.count
        let strategyForRow =
            !draft.editing && !draft.selection["existing"][option.id].isNull
            ? draft.selection["existing"][option.id].planText("strategy", or: "fixed") : settings["strategy"].string
        let target = parent.isEmpty && strategyForRow != "fixed"
        let stacked = size >= .xxLarge || draft.input(option.id).count > 9
        let layout =
            stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
        return layout {
            HStack(spacing: 10) {
                if !size.isAccessibilitySize {
                    CategoryIcon(category: option.category, size: parent.isEmpty ? 32 : 26)
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(option.name).fontWeight(parent.isEmpty ? .medium : .regular)
                    if let balance = current?.balance(for: option.id) {
                        balanceLabel(balance, parent: parent)
                    } else if !parent.isEmpty {
                        Text("Within \(parentName(parent))")
                            .font(.footnote).foregroundStyle(Color("SupportingText"))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            TextField(
                target ? "Target" : "Limit",
                text: Binding(
                    get: { draft.input(option.id) },
                    set: { draft.amounts[option.id] = $0 }
                )
            )
            .textFieldStyle(.roundedBorder)
            .font(.body.weight(.semibold)).monospacedDigit()
            .keyboardType(.decimalPad).multilineTextAlignment(stacked ? .leading : .trailing)
            .frame(maxWidth: stacked ? .infinity : 120, minHeight: 44)
            .accessibilityLabel(option.label + (target ? " target balance" : " limit"))
            .accessibilityIdentifier("limit.amount.\(option.id)")
        }
        .padding(.leading, size.isAccessibilitySize ? 0 : CGFloat(depth) * 18)
    }

    private func parentName(_ id: String) -> String {
        draft.choices.first { $0.id == id }?.name ?? store.planName(id)
    }

    private func balanceLabel(_ balance: JSON, parent: String) -> some View {
        let remaining = balance["remaining"].int
        let carry = balance["carry"].int
        let constrained = !parent.isEmpty && remaining < balance["amount"].int + carry - balance["spent"].int
        let status = remaining < 0 ? "\(store.money(-remaining)) over" : "\(store.money(remaining)) left"
        let context = constrained || (size.isAccessibilitySize && !parent.isEmpty) ? " in \(parentName(parent))" : ""
        let rollover = carry == 0 ? "" : " · \(store.money(carry)) rollover"
        return Text(status + context + rollover)
            .font(.footnote).monospacedDigit()
            .foregroundStyle(remaining < 0 ? Color("OverBudget") : Color("SupportingText"))
    }

    private func summary(_ value: Preview) -> some View {
        Section {
            DisclosureGroup {
                PlanValue("Planned", value.total("target"))
                if value.total("carry") != 0 { PlanValue("Rollover", value.total("carry")) }
                PlanValue("Spent", value.total("spent"))
            } label: {
                let remaining = value.total("remaining")
                PlanValue(remaining < 0 ? "Over this period" : "Left this period", abs(remaining))
                    .fontWeight(.semibold)
                    .foregroundStyle(remaining < 0 ? Color("OverBudget") : Color.primary)
            }
        }
    }

    @ViewBuilder private var options: some View {
        Section {
            Picker("Repeats", selection: $recurring) {
                Text("Every period").tag("period")
                Text("Only this period").tag("once")
                Text("Custom").tag("custom")
            }.onChange(of: recurring) { if recurring != "period" { strategy = "fixed" } }
            if recurring == "custom" { PlanCadenceFields(schedule: $cadence) }
            if recurring == "period" {
                Picker("Limit rule", selection: $strategy) {
                    Text("Fixed amount").tag("fixed")
                    Text("Refill to this limit").tag("refill")
                    Text("Reach a balance by date").tag("balance")
                }.onChange(of: strategy) { if strategy != "fixed" { rollover = true } }
                if strategy == "balance" { datePicker("Deadline", $by) }
            }
            if recurring != "once" {
                Toggle("Roll over unused limit", isOn: $rollover).disabled(strategy != "fixed")
                if rollover { Toggle("Carry overspending", isOn: $deficit) }
            }
        } header: {
            Text(draft.reusing ? "Schedule for New Limits" : "Schedule")
        } footer: {
            if strategy != "fixed" && !draft.selection["within"].object.isEmpty {
                Text("Targets apply to parents. Sublimits set spending for each period.")
            }
        }
        Section {
            Toggle("Limit to specific accounts", isOn: $specific)
                .onChange(of: specific) { if specific && accounts.isEmpty { accounts = Set(eligible.map(\.id)) } }
            if specific {
                ForEach(eligible) { PlanSetChoice(title: $0.planName, id: $0.id, selected: $accounts) }
            }
        }
        if recurring != "once" {
            Section {
                DisclosureGroup("Adjustments", isExpanded: $showAdjustments) {
                    Toggle("Pause contributions", isOn: $snooze)
                    if snooze { datePicker("Resume from", $until) }
                    Picker("Cover overspending from", selection: $cover) {
                        Text("None").tag("")
                        ForEach(
                            store.planRows.filter {
                                $0.planLimitID != draft.id && !draft.absorbed.contains($0.planLimitID)
                            }, id: \.planLimitID
                        ) {
                            Text($0.planName).tag($0.planLimitID)
                        }
                    }
                    if !cover.isEmpty { Stepper("Priority \(priority)", value: $priority, in: 0...max(999, priority)) }
                }
            }
        }
    }

    private func datePicker(_ title: String, _ value: Binding<String>) -> some View {
        DatePicker(
            title,
            selection: Binding(
                get: { dayDate(value.wrappedValue) }, set: { value.wrappedValue = isoDay($0) }
            ), in: dayDate(draft.start)..., displayedComponents: .date)
    }
}

struct AmountException: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    @State private var amount: String
    @State private var permanent = false
    init(store: BudgetStore, row: JSON) {
        self.row = row
        _amount = State(initialValue: moneyText(row["target"].int, store.currency))
    }
    var body: some View {
        let target = store.result["targets"][row.planLimitID]
        PlanForm(
            "Change Limit",
            action: {
                let value: JSON = .int(try planAmount(amount, store.currency, zero: true))
                if permanent {
                    var change = target
                    change["from"] = .string(store.planStart)
                    change["amount"] = value
                    return ["kind": "target", "value": change]
                }
                return [
                    "kind": "override",
                    "value": [
                        "categoryId": .string(row.planLimitID), "period": .string(store.planStart), "amount": value,
                    ],
                ]
            }
        ) {
            Section {
                PlanMoney(row.planName, $amount)
                if !target.isNull && !target["once"].bool {
                    Picker("Apply to", selection: $permanent) {
                        Text("This period only").tag(false)
                        Text("This and future periods").tag(true)
                    }.onChange(of: permanent) { _, on in
                        amount = moneyText(on ? target["amount"].int : row["target"].int, store.currency)
                    }
                }
            } footer: {
                if permanent {
                    Text("Starts \(dayLabel(store.planStart)).")
                } else if !target.isNull && !target["once"].bool {
                    Text("Includes scheduled bills. The regular limit resumes next period.")
                } else {
                    Text("Includes scheduled bills.")
                }
            }
            PlanValue("Spent", row["spent"].int)
            if !target["limits"].array.isEmpty {
                Section {
                    ForEach(target["limits"].array, id: \.self) { cap in
                        PlanValue(store.planCategoryLabel(cap["categoryId"].string), cap["amount"].int)
                    }
                } header: {
                    Text("Subcategory limits")
                } footer: {
                    Text("Sublimits stay in place within the new limit.")
                }
            }
        }
    }
}

struct MoveLimit: View {
    @Environment(BudgetStore.self) private var store
    @State private var source: String
    @State private var destination: String
    @State private var amount = ""

    init(store: BudgetStore, row: JSON? = nil) {
        let src =
            (row?.freeToMove ?? 0) > 0 ? row?.planLimitID : store.planRows.first { $0.freeToMove > 0 }?.planLimitID
        let preferred = row?.planLimitID != src ? row?.planLimitID : nil
        let fallback =
            store.planRows.first { $0.planLimitID != src && $0["remaining"].int < 0 }
            ?? store.planRows.first { $0.planLimitID != src }
        _source = State(initialValue: src ?? "")
        _destination = State(initialValue: preferred ?? fallback?.planLimitID ?? "")
    }

    private func action() throws -> JSON {
        guard let origin = store.planRows.first(where: { $0.planLimitID == source }),
            !destination.isEmpty, destination != source
        else { throw BudgetFailure("Select two different limits.") }
        let move = try planAmount(amount, store.currency)
        guard move <= origin.freeToMove else {
            throw BudgetFailure("You can move up to \(store.money(origin.freeToMove)).")
        }
        return [
            "kind": "plan",
            "value": [
                "id": .string(newID()), "type": "move", "period": .string(store.planStart),
                "source": .string(source), "destination": .string(destination), "amount": .int(move),
            ],
        ]
    }

    var body: some View {
        PlanForm("Move Limit", saveLabel: "Move", action: action) {
            Section {
                Picker("From", selection: $source) {
                    Text("Choose").tag("")
                    ForEach(store.planRows.filter { $0.freeToMove > 0 }, id: \.planLimitID) {
                        Text("\($0.planName) · \(store.money($0.freeToMove))").tag($0.planLimitID)
                    }
                }
                Picker("To", selection: $destination) {
                    Text("Choose").tag("")
                    ForEach(store.planRows, id: \.planLimitID) { Text($0.planName).tag($0.planLimitID) }
                }
                PlanMoney("Amount", $amount)
            } footer: {
                Text("Moves exclude bill reserves and affect only this period’s budget. Bank balances stay the same.")
            }
            if let from = store.planRows.first(where: { $0.planLimitID == source }),
                let to = store.planRows.first(where: { $0.planLimitID == destination }),
                let n = minorUnits(amount, store.currency), n > 0, n <= from.freeToMove, source != destination
            {
                Section("After this move") {
                    PlanValue(from.planName, from["remaining"].int - n)
                    PlanValue(to.planName, to["remaining"].int + n)
                }
            }
            let moves = store.data["plans"].array.filter {
                $0["type"] == "move" && $0["period"].string == store.planStart
            }
            if !moves.isEmpty {
                Section("Moves this period") {
                    ForEach(moves) { move in
                        let from = store.planName(move["source"].string)
                        let to = store.planName(move["destination"].string)
                        PlanValue("\(from) → \(to)", move["amount"].int)
                        PlanCommand(
                            "Undo Move", "arrow.uturn.backward",
                            ["kind": "removePlanning", "entity": "plans", "id": move["id"]],
                            message: "Undo this move and recalculate both budgets?", close: true)
                    }
                }
            }
        }
    }
}

struct PlanConfiguration: View {
    @Environment(BudgetStore.self) private var store
    @State private var spending: Set<String>
    @State private var all: Bool
    @State private var cash: Set<String>
    @State private var days: Int
    @State private var section: Int
    @State private var schedule: PlanCadence
    @State private var removeConflicts = false
    let locked: Bool

    init(store: BudgetStore, funding: Bool = false) {
        let d = store.data
        let f = d["funding"][0]
        let a = store.result["planAccounts"]
        _spending = State(initialValue: Set((a.isNull ? store.planAccounts.map { $0["id"] } : a.array).map(\.string)))
        _all = State(initialValue: a.isNull)
        _cash = State(initialValue: Set(f["accounts"].array.map(\.string)))
        _days = State(initialValue: f["days"].isNull ? 30 : f["days"].int)
        _section = State(initialValue: funding ? 1 : 0)
        locked =
            !d["settings"]["activated"].isNull || !d["settings"]["history"].array.isEmpty
            || d["targets"].array.contains { !$0["inactive"].bool }
            || ["plans", "overrides", "envelopes", "bills"].contains { !d[$0].array.isEmpty }
            || d["categories"].array.contains { !$0["moves"].array.isEmpty }
        var value = PlanCadence(d["settings"]["schedule"], store.planStart)
        if locked { value.date = store.result["currentPeriod"]["end"].string }
        _schedule = State(initialValue: value)
    }

    private func action() throws -> JSON {
        if section == 2 {
            let preview = try PeriodPreview(store: store, schedule: schedule)
            guard preview.conflicts.isEmpty || removeConflicts else {
                throw BudgetFailure("Review future limits that fall between the new start dates before saving.")
            }
            var settings = store.data["settings"]
            settings["schedule"] = schedule.value()
            let change: JSON = ["kind": "settings", "value": settings]
            return .array(preview.conflicts.map(\.removal) + [change])
        }
        let accounts = store.planAccounts.filter { section == 0 || $0["kind"] == "cash" }
        let ids = accounts.filter { (section == 0 ? spending : cash).contains($0.id) }.map { $0["id"] }
        guard (section == 0 && all) || !ids.isEmpty else { throw BudgetFailure("Choose at least one account.") }
        if section == 1 {
            return ["kind": "funding", "value": ["id": "household", "accounts": .array(ids), "days": .int(days)]]
        }
        return [
            "kind": "plan",
            "value": [
                "type": "accounts", "id": .string(newID()), "all": .bool(all),
                "accounts": .array(all ? [] : ids), "period": .string(store.planStart),
            ],
        ]
    }

    var body: some View {
        PlanForm("Period & Accounts", action: action) {
            Picker("Change", selection: $section) {
                Text("Spending").tag(0)
                Text("Funding").tag(1)
                Text("Calendar").tag(2)
            }
            .pickerStyle(.segmented)
            if section == 0 {
                Section {
                    Toggle("All eligible accounts", isOn: $all)
                    if !all {
                        ForEach(store.planAccounts) {
                            PlanSetChoice(title: $0.planName, id: $0.id, selected: $spending)
                        }
                    }
                } footer: {
                    Text(
                        "From \(dayLabel(store.planStart)), count spending on the selected accounts in \(store.currency)."
                    )
                }
            } else if section == 1 {
                Section {
                    ForEach(store.planAccounts.filter { $0["kind"] == "cash" }) {
                        PlanSetChoice(title: $0.planName, id: $0.id, selected: $cash)
                    }
                    Stepper("Protect \(days) days", value: $days, in: 1...366)
                } footer: {
                    Text(
                        "Use selected cash accounts to fund envelopes. Keep enough for payments due within the next \(days) days."
                    )
                }
                if let candidate = try? action() { FundingEstimate(candidate: candidate) }
            } else {
                Section {
                    if locked { LabeledContent("Starts", value: dayLabel(schedule.date)) }
                    PlanCadenceFields(schedule: $schedule, showDate: !locked)
                } footer: {
                    Text(
                        locked
                            ? "The new calendar starts at the next reset so earlier periods stay intact."
                            : "Choose when each new budget period begins.")
                }
                PeriodReview(schedule: schedule, removeConflicts: $removeConflicts)
                    .onChange(of: schedule.value()) { removeConflicts = false }
            }
        }
    }
}

struct PlanOrder: View {
    @State private var categories: [JSON]
    @Environment(BudgetStore.self) private var store
    init(store: BudgetStore) {
        let sorted = store.data["categories"].array.enumerated().sorted {
            ($0.element["position"].isNull ? $0.offset : $0.element["position"].int)
                < ($1.element["position"].isNull ? $1.offset : $1.element["position"].int)
        }.map(\.element)
        _categories = State(initialValue: sorted)
    }
    var body: some View {
        PlanForm(
            "Category Order",
            action: {
                ["kind": "orderCategories", "ids": .array(categories.map { $0["id"] })]
            }
        ) {
            Section {
                ForEach(categories) { c in
                    Label {
                        Text(store.planCategoryLabel(c.id))
                    } icon: {
                        CategoryIcon(category: c, size: 30)
                    }
                }.onMove { categories.move(fromOffsets: $0, toOffset: $1) }
            }.environment(\.editMode, .constant(.active))
            PlanCommand(
                "Move Budget to Trash", "trash",
                [
                    "kind": "plan",
                    "value": ["type": "trash", "period": .string(store.planStart), "id": .string(newID())],
                ],
                message: "You can restore limits and rollover later. Accounts and transactions stay in place.",
                destructive: true, close: true)
        }
    }
}

struct BranchLimits: View {
    @Environment(BudgetStore.self) private var store
    let category: String
    let merge: Bool
    let children: [JSON]
    @State private var values: [String: String] = [:]
    @State private var weights: [String: String] = [:]
    @State private var amount: String

    init(store: BudgetStore, category: String, merge: Bool) {
        self.category = category
        self.merge = merge
        children = store.data["categories"].array.filter {
            !$0["archived"].bool && $0.planParent(store.planStart) == category
        }
        let ids = Set(children.map(\.id))
        let sum = store.planRows.filter { ids.contains($0["categories"][0].string) }.reduce(0) { $0 + $1["target"].int }
        _amount = State(initialValue: moneyText(sum, store.currency))
    }

    private var hasNestedLimits: Bool {
        let roots = merge ? Set(children.map(\.id)) : Set([category])
        return store.planRows.contains { row in
            roots.contains(row["categories"][0].string) && !row["limits"].array.isEmpty
        }
    }

    private func action() throws -> JSON {
        let lines: [JSON] = try children.map { c in
            let amount = merge ? 0 : try planAmount(values[c.id] ?? "", store.currency, zero: true)
            guard let weight = Int(weights[c.id] ?? "1"), weight >= 0 else {
                throw BudgetFailure("Enter a whole number for each rollover share.")
            }
            return ["categoryId": c["id"], "amount": .int(amount), "weight": .int(weight)]
        }
        var value: JSON = [
            "type": .string(merge ? "merge" : "split"), "categoryId": .string(category),
            "lines": .array(lines), "period": .string(store.planStart), "id": .string(newID()),
        ]
        if merge { value["amount"] = .int(try planAmount(amount, store.currency, zero: true)) }
        return ["kind": "plan", "value": value]
    }

    var body: some View {
        PlanForm(merge ? "Combine Limits" : "Split Limit", saveDisabled: hasNestedLimits, action: action) {
            if hasNestedLimits {
                Label(
                    "Edit the affected limits and remove subcategory limits before splitting or combining them.",
                    systemImage: "exclamationmark.triangle")
            } else if merge {
                PlanMoney("Combined limit", $amount)
                ForEach(children) { Text($0.planName) }
            } else {
                ForEach(children) { c in
                    Section(c.planName) {
                        PlanMoney("Limit", $values.planValue(c.id))
                        LabeledContent("Rollover shares") {
                            TextField("Shares", text: $weights.planValue(c.id, "1")).multilineTextAlignment(.trailing)
                                .keyboardType(.numberPad)
                        }
                    }
                }
            }
            Text(
                "This replaces limits on \(store.planCategoryLabel(category)) and its subcategories from \(dayLabel(store.planStart)). Rollover shares divide the previous balance. To change this later, start in another period."
            ).foregroundStyle(.secondary)
        }
    }
}

private struct FundingEstimate: View {
    @Environment(BudgetStore.self) private var store
    let candidate: JSON
    @State private var summary: JSON = .null
    @State private var issue: String?

    var body: some View {
        Section {
            if let issue {
                Text(issue).foregroundStyle(.secondary)
            } else if !summary.isNull {
                LabeledContent("Protected through", value: dayLabel(summary["through"].string))
                if summary["shortfall"].int > 0 {
                    PlanValue("Shortfall", summary["shortfall"].int).foregroundStyle(.red)
                } else {
                    PlanValue("Available to set aside", summary["available"].int)
                }
            } else {
                ProgressView()
            }
        }
        .task(id: candidate) {
            issue = nil
            summary = .null
            do {
                try await Task.sleep(for: .milliseconds(200))
                summary = try store.previewPlan(candidate)["envelope"]
            } catch is CancellationError {} catch { issue = error.localizedDescription }
        }
    }
}

private struct PeriodPreview {
    struct Adjustment {
        let item: JSON
        let target: Bool
        var day: String { item[target ? "from" : "period"].string }
        var removal: JSON {
            if target { return ["kind": "clearTarget", "categoryId": item["categoryId"], "from": item["from"]] }
            return ["kind": "clearOverride", "categoryId": item["categoryId"], "period": item["period"]]
        }
    }

    var periods: [JSON] = []
    var conflicts: [Adjustment] = []
    var kept: [Adjustment] = []

    @MainActor init(store: BudgetStore, schedule: PlanCadence) throws {
        let snapshot: JSON = ["settings": ["schedule": schedule.value()]]
        let next = store.result["currentPeriod"]["end"].string
        var cache: [String: JSON] = [:]
        func period(_ date: String) throws -> JSON {
            if let known = cache[date] { return known }
            let p = try store.evaluate("periodAt", [snapshot, .string(date)])
            cache[date] = p
            return p
        }
        var date = schedule.date
        for _ in 0..<3 {
            let p = try period(date)
            periods.append(p)
            date = p["end"].string
        }
        let targets = store.data["targets"].array.map { Adjustment(item: $0, target: true) }
        let overrides = store.data["overrides"].array.map { Adjustment(item: $0, target: false) }
        for edit in (targets + overrides).sorted(by: { $0.day < $1.day }) where edit.day >= next {
            if try period(edit.day)["start"].string == edit.day { kept.append(edit) } else { conflicts.append(edit) }
        }
    }
}

private struct PeriodReview: View {
    @Environment(BudgetStore.self) private var store
    let schedule: PlanCadence
    @Binding var removeConflicts: Bool

    var body: some View {
        if let preview = try? PeriodPreview(store: store, schedule: schedule) {
            Section("First Three Periods") {
                ForEach(preview.periods, id: \.self) { period in
                    let end = shifted(period["end"].string, by: -1)
                    Text("\(dayLabel(period["start"].string)) – \(dayLabel(end))")
                }
            }
            if !preview.conflicts.isEmpty {
                Section {
                    Label("These limits fall between the new start dates.", systemImage: "exclamationmark.triangle")
                    adjustments(preview.conflicts)
                    Toggle("Remove these changes when saving", isOn: $removeConflicts)
                } header: {
                    Text("Review Changes")
                }
            }
            if !preview.kept.isEmpty {
                Section {
                    DisclosureGroup("Future limits that keep their dates") { adjustments(preview.kept) }
                }
            }
        } else {
            Text("Choose a valid start date and interval.").foregroundStyle(.secondary)
        }
    }

    private func adjustments(_ changes: [PeriodPreview.Adjustment]) -> some View {
        ForEach(changes.indices, id: \.self) { index in
            let edit = changes[index]
            LabeledContent {
                Text(store.money(edit.item["amount"].int)).monospacedDigit()
            } label: {
                Text(store.planName(edit.item["categoryId"].string))
                Text("\(dayLabel(edit.day)) · \(edit.target ? "Target" : "Exception")")
            }
        }
    }
}
