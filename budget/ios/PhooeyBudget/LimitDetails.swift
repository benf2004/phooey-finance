import SwiftUI

// A nested limit constrains the parent's purchases. Display it alongside
// its parent but keep it out of household rollups and move destinations.
struct SubcategoryLimits: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON

    private var ordered: [JSON] {
        let limits = row["limits"].array
        let ids = Set(limits.map { $0["categoryId"].string })
        let nested = Dictionary(grouping: limits) { limit in
            let parent = store.category(limit["categoryId"].string).planParent(store.planStart)
            return ids.contains(parent) ? parent : ""
        }
        return (nested[""] ?? []).flatMap { [$0] + (nested[$0["categoryId"].string] ?? []) }
    }

    var body: some View {
        if !ordered.isEmpty {
            Section("Subcategory Limits") {
                ForEach(ordered, id: \.self) { item in
                    let id = item["categoryId"].string
                    let parent = store.category(id).planParent(store.planStart)
                    let indent = row["limits"].array.contains { $0["categoryId"].string == parent }
                    NavigationLink {
                        SubcategoryDetail(ownerID: row.planLimitID, categoryID: id)
                    } label: {
                        LimitLine(item: item, nested: indent, owner: row)
                    }
                }
            }
        }
    }
}

struct LimitLine: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let item: JSON
    var nested = false
    var owner: JSON?
    var detail = false

    private var parentName: String {
        let id = item["categoryId"].string
        let parent = store.category(id).planParent(store.planStart)
        let row =
            owner
            ?? store.planRows.first { row in
                row["limits"].array.contains { $0["categoryId"].string == id }
            }
        return row?["limits"].array.first { $0["categoryId"].string == parent }?.planName
            ?? row?.planName ?? store.planCategoryLabel(parent)
    }

    var body: some View {
        let left = item["remaining"].int
        let cap = item["amount"].isNull ? item["available"].int : item["amount"].int + item["carry"].int
        let used = item["spent"].int
        let constrained = !item["amount"].isNull && left < cap - used
        let layout =
            size >= .xxLarge || detail
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3)) : AnyLayout(HStackLayout())
        VStack(alignment: .leading, spacing: detail ? 12 : 7) {
            layout {
                if !detail {
                    Text(item.planName).font(.body.weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                Text(left < 0 ? "\(store.money(abs(left))) over" : "\(store.money(left)) left")
                    .font(detail ? .system(.title, design: .rounded, weight: .bold) : .subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(left < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
            }
            if cap > 0 {
                ProgressView(value: min(1, max(0, Double(used) / Double(cap))))
                    .tint(left < 0 ? Color("OverBudget") : categoryColor(store.category(item["categoryId"].string)))
                    .accessibilityHidden(true)
            }
            Text("\(store.money(used)) spent of \(store.money(cap))")
                .foregroundStyle(Color("SupportingText")).font(detail ? .subheadline : .footnote)
            if constrained {
                Label("Limited by \(parentName)", systemImage: "arrow.turn.up.left")
                    .font(.footnote).foregroundStyle(Color("SupportingText"))
            } else if detail {
                Text("Within \(parentName)").font(.footnote).foregroundStyle(Color("SupportingText"))
            }
        }
        .padding(.leading, nested && !size.isAccessibilitySize ? 22 : 0)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityHint(detail ? "" : "View this limit and its purchases")
    }
}

struct SubcategoryDetail: View {
    @Environment(BudgetStore.self) private var store
    let ownerID: String
    let categoryID: String
    @State private var editing = false
    private var owner: JSON { store.planRows.first { $0.planLimitID == ownerID } ?? .null }
    private var item: JSON { owner["limits"].array.first { $0["categoryId"].string == categoryID } ?? .null }

    var body: some View {
        List {
            if item.isNull {
                ContentUnavailableView("No Limit This Period", systemImage: "calendar")
            } else {
                Section {
                    LimitLine(item: item, owner: owner, detail: true)
                    if item["carry"].int != 0 {
                        PlanValue("Limit", item["amount"].int)
                        PlanValue("Rollover", item["carry"].int)
                    }
                }
                PlanPurchases(row: item)
            }
        }
        .navigationTitle(item.planName)
        .toolbar {
            if store.canEdit && !item.isNull {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit Limits", systemImage: "pencil") { editing = true }
                        .disabled(!store.planWritable)
                }
            }
        }
        .sheet(isPresented: $editing) { LimitEditor(store: store, row: owner) }
    }
}

struct AssignmentReview: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    @State private var choices: [Int: String] = [:]
    @State private var preview: JSON = .null
    @State private var issue: String?

    var body: some View {
        PlanForm(
            "Review Overlaps", saveLabel: "Confirm", saveDisabled: preview["actions"].array.isEmpty,
            action: {
                guard !preview["actions"].array.isEmpty else {
                    throw BudgetFailure("Review each assignment before saving.")
                }
                return preview["actions"]
            }
        ) {
            ForEach(rows.indices, id: \.self) { index in
                let row = rows[index]
                Section {
                    Picker(
                        store.planCategoryLabel(row.id),
                        selection: Binding(
                            get: { choices[index] ?? "" },
                            set: {
                                choices[index] = $0
                                recalculate()
                            }
                        )
                    ) {
                        Text("Choose a Limit").tag("")
                        ForEach(row["owners"].array, id: \.self) { owner in
                            Text(store.planName(owner.string)).tag(owner.string)
                        }
                    }
                } header: {
                    Text("From \(dayLabel(row["day"].string))")
                } footer: {
                    if index == rows.indices.last {
                        Text(
                            "Each category stays with one limit. Limits left without categories end on the date shown.")
                    }
                }
            }
            if let issue { Text(issue).foregroundStyle(Color("OverBudget")) }
            ForEach(preview["changes"].array, id: \.self) { change in
                Section("Changes for \(dayLabel(change["day"].string))") {
                    ForEach(["target", "carry", "spent", "remaining"], id: \.self) { key in
                        let title = ["target": "Planned", "carry": "Rollover"][key] ?? key.capitalized
                        LabeledContent(title) {
                            Text("\(store.money(change["before"][key].int)) → \(store.money(change["after"][key].int))")
                                .monospacedDigit()
                        }
                    }
                }
            }
        }
    }
    private func recalculate() {
        issue = nil
        preview = .null
        let values = rows.indices.map { JSON.string(choices[$0] ?? "") }
        guard !values.contains("") else { return }
        do { preview = try store.evaluate("compareAssignments", [store.data, .array(rows), .array(values)]) } catch {
            issue = error.localizedDescription
        }
    }
}
