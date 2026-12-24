import Foundation
import SwiftUI

extension Binding where Value == [String: String] {
    func planValue(_ key: String, _ fallback: String = "") -> Binding<String> {
        Binding<String>(get: { wrappedValue[key] ?? fallback }, set: { wrappedValue[key] = $0 })
    }
}

extension BudgetStore {
    var planRows: [JSON] { result["plan"]["budgets"].array }
    var planStart: String { result["period"]["start"].string }
    var planWritable: Bool { canEdit && online && !busy }

    var planAccounts: [JSON] {
        data["accounts"].array.filter {
            !$0["archived"].bool && !$0["excluded"].bool && $0["currency"].string == currency
        }
    }

    func planCategoryLabel(_ id: String) -> String {
        var path: [String] = []
        var key = id
        while !key.isEmpty && path.count < 3 {
            let c = category(key)
            if c.id.isEmpty { break }
            path.insert(c["name"].string, at: 0)
            key = c.planParent(planStart)
        }
        return path.isEmpty ? "Uncategorized" : path.joined(separator: " › ")
    }

    func planName(_ id: String) -> String {
        let group = data["budgets"].array + data["envelopes"].array
        return group.first { $0.id == id }?["name"].string ?? planCategoryLabel(id)
    }

    func previewPlan(_ action: JSON) throws -> JSON {
        try evaluate("preview", [data, action, .string(day), .string(today)])["result"]
    }
}

extension JSON {
    func planParent(_ day: String) -> String {
        if self["moves"].array.isEmpty { return self["parentId"].string }
        return self["moves"].array.last { $0["from"].string <= day }?["parentId"].string ?? ""
    }
    var planLimitID: String { self["budgetId"].string }
    var freeToMove: Int { max(0, self["remaining"].int - self["reserved"].int) }
    var planName: String { self["name"].string }
    func planText(_ key: String, or fallback: String) -> String {
        self[key].string.isEmpty ? fallback : self[key].string
    }
    mutating func planSet(_ key: String, _ value: String?) {
        if let value, !value.isEmpty { self[key] = .string(value) } else { remove(key) }
    }
}

func planAmount(_ text: String, _ currency: String, zero: Bool = false) throws -> Int {
    guard let n = minorUnits(text, currency), n <= 1_000_000_000_000, zero ? n >= 0 : n > 0 else {
        throw BudgetFailure(
            zero
                ? "Enter zero or more in \(currency)."
                : "Enter a positive amount in \(currency).")
    }
    return n
}

struct PlanDate: View {
    let title: String
    @Binding var day: String
    init(_ title: String, _ day: Binding<String>) {
        self.title = title
        self._day = day
    }
    var body: some View {
        DatePicker(
            title,
            selection: Binding(
                get: { dayDate(day) },
                set: { day = isoDay($0) }
            ), displayedComponents: .date)
    }
}

struct PlanMoney: View {
    @Environment(BudgetStore.self) private var store
    let title: String
    @Binding var value: String
    let currency: String?

    init(_ title: String, _ value: Binding<String>, _ currency: String? = nil) {
        self.title = title
        self._value = value
        self.currency = currency
    }

    var body: some View {
        LabeledContent(title) {
            TextField(currency ?? store.currency, text: $value)
                .keyboardType(.decimalPad).monospacedDigit().multilineTextAlignment(.trailing)
                .accessibilityLabel(title)
        }
    }
}

struct PlanCadence {
    var date: String
    var unit: String
    var interval: Int

    init(_ base: JSON, _ date: String) {
        self.date = base.planText("anchor", or: date)
        self.unit = base.planText("unit", or: "month")
        self.interval = max(base["interval"].int, 1)
    }

    func value(_ anchor: String? = nil) -> JSON {
        ["anchor": .string(anchor ?? date), "unit": .string(unit), "interval": .int(interval)]
    }
}

struct PlanCadenceFields: View {
    @Binding var schedule: PlanCadence
    var showDate = true
    var body: some View {
        if showDate { PlanDate("First date", $schedule.date) }
        Picker("Frequency", selection: $schedule.unit) {
            Text("Daily").tag("day")
            Text("Weekly").tag("week")
            Text("Twice monthly").tag("twice-monthly")
            Text("Monthly").tag("month")
            Text("Yearly").tag("year")
        }
        Stepper("Interval × \(schedule.interval)", value: $schedule.interval, in: 1...366)
    }
}

/// Keeps a draft bound to the household and revision where editing began.
struct PlanForm<Fields: View>: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    @State private var saving = false
    @State private var original: String?
    let title: String
    let saveLabel: String
    let saveDisabled: Bool
    let action: () throws -> JSON
    let fields: Fields

    init(
        _ title: String, saveLabel: String = "Save", saveDisabled: Bool = false, action: @escaping () throws -> JSON,
        @ViewBuilder fields: () -> Fields
    ) {
        self.title = title
        self.saveLabel = saveLabel
        self.saveDisabled = saveDisabled
        self.action = action
        self.fields = fields()
    }

    private var context: String {
        "\(store.household.id)|\(store.session["userId"].string)|\(store.data["revision"].int)|\(store.planStart)"
    }

    var body: some View {
        NavigationStack {
            Form {
                if original != nil && original != context && !saving {
                    Text(
                        "The household or budget changed. Close this form and review the latest amounts."
                    )
                    .foregroundStyle(.secondary)
                } else if !store.online {
                    Label("Reconnect to save.", systemImage: "wifi.slash")
                }
                fields
            }
            .disabled(saving)
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .listSectionSpacing(16)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        guard !saving, store.planWritable, original == context else { return }
                        saving = true
                        Task {
                            defer { saving = false }
                            do {
                                try await store.save(action())
                                dismiss()
                            } catch { failure = error.localizedDescription }
                        }
                    } label: {
                        if saving {
                            ProgressView().accessibilityLabel("Saving")
                        } else {
                            Text(saveLabel)
                        }
                    }
                    .disabled(saveDisabled || saving || !store.planWritable || original != context)
                }
            }
            .onAppear { if original == nil { original = context } }
            .alert("Couldn’t Save", isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })) {
                Button("OK") {}
            } message: {
                Text(failure ?? "")
            }
        }
        .interactiveDismissDisabled(saving)
    }
}

struct PlanCommand: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false
    @State private var saving = false
    @State private var error: String?
    let title: String
    let icon: String
    let message: String?
    let destructive: Bool
    let close: Bool
    let action: JSON

    init(
        _ title: String, _ icon: String, _ action: JSON, message: String? = nil, destructive: Bool = false,
        close: Bool = false
    ) {
        self.title = title
        self.icon = icon
        self.message = message
        self.destructive = destructive
        self.close = close
        self.action = action
    }

    private func save() {
        guard !saving, store.planWritable else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.save(action)
                if close { dismiss() }
            } catch { self.error = error.localizedDescription }
        }
    }

    var body: some View {
        Button(role: destructive ? .destructive : nil) {
            if message == nil { save() } else { confirm = true }
        } label: {
            Label(title, systemImage: icon)
        }
        .disabled(!store.planWritable || saving)
        .confirmationDialog(title, isPresented: $confirm, titleVisibility: .visible) {
            Button(title, role: destructive ? .destructive : nil) { save() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(message ?? "")
        }
        .alert("Couldn’t Save", isPresented: Binding(get: { error != nil }, set: { _ in error = nil })) {
            Button("OK") {}
        } message: {
            Text(error ?? "")
        }
    }
}

struct PlanSetChoice: View {
    let title: String
    let id: String
    @Binding var selected: Set<String>

    var body: some View {
        Toggle(
            title,
            isOn: Binding(
                get: { selected.contains(id) },
                set: {
                    if $0 { selected.insert(id) } else { selected.remove(id) }
                }))
    }
}

struct PlanCategories: View {
    @Environment(BudgetStore.self) private var store
    @Binding var selected: Set<String>
    @Binding var extras: [JSON]
    let owner: String
    @State private var name = ""

    var body: some View {
        Section {
            NavigationLink {
                List {
                    Section {
                        ForEach(store.data["categories"].array + extras) { c in
                            if !c["archived"].bool {
                                let taken = store.result["owners"][c.id].string
                                let label = extras.contains(c) ? c.planName : store.planCategoryLabel(c.id)
                                if !taken.isEmpty && taken != owner && !selected.contains(c.id) {
                                    LabeledContent(label, value: store.planName(taken)).foregroundStyle(.secondary)
                                } else {
                                    PlanSetChoice(title: label, id: c.id, selected: $selected)
                                }
                            }
                        }
                    } footer: {
                        Text(
                            "Parent categories include subcategories. Each purchase can use only one budget or envelope."
                        )
                    }
                    Section("New category") {
                        TextField("Category name", text: $name)
                        Button("Add to Draft") {
                            let id = newID()
                            extras.append([
                                "id": .string(id), "name": .string(name.trimmingCharacters(in: .whitespaces)),
                            ])
                            selected.insert(id)
                            name = ""
                        }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                .navigationTitle("Categories")
            } label: {
                LabeledContent("Categories", value: selected.isEmpty ? "Choose" : "\(selected.count) selected")
            }
        } footer: {
            Text(
                (store.data["categories"].array + extras).filter { selected.contains($0.id) }.map(\.planName).joined(
                    separator: ", "))
        }
    }
}

struct PlanValue: View {
    @Environment(BudgetStore.self) private var store
    let title: String
    let amount: Int
    let currency: String?
    init(_ title: String, _ amount: Int, _ currency: String? = nil) {
        self.title = title
        self.amount = amount
        self.currency = currency
    }
    var body: some View {
        LabeledContent(title) { Text(store.money(amount, currency)).monospacedDigit() }
    }
}
