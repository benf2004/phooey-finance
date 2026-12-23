import Foundation
import SwiftUI

struct BudgetScreen: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var wantsWide = false
    @State private var editingDetail = false
    @State private var wide = false
    @State private var selection: String?
    @State private var pushed: String?
    @State private var sheet: Editor?
    @State private var sort = 0

    private enum Editor: String, Identifiable {
        case account, create, move, settings, order, assignments
        var id: Self { self }
    }

    private var sorted: [JSON] {
        switch sort {
        case 1: store.planRows.sorted { $0["remaining"].int < $1["remaining"].int }
        case 2: store.planRows.sorted { $0["spent"].int > $1["spent"].int }
        default: store.planRows
        }
    }

    private var active: String? {
        if let selection, store.planRows.contains(where: { $0.planLimitID == selection }) { return selection }
        return sorted.first?.planLimitID
    }

    private var trash: JSON? { store.data["plans"].array.first { $0["type"] == "trash" } }

    var body: some View {
        HStack(spacing: 0) {
            List {
                Section {
                    PeriodPicker().listRowSeparator(.hidden)
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 0, trailing: 16))
                    if let trash {
                        Label("Budget in Trash", systemImage: "trash")
                        if store.canEdit {
                            PlanCommand(
                                "Restore Budget", "arrow.uturn.backward",
                                ["kind": "removePlanning", "entity": "plans", "id": trash["id"]],
                                message: "Recalculate limits using the latest transactions.")
                        }
                    } else if !store.planRows.isEmpty {
                        PlanOverview(
                            rows: sorted,
                            totals: store.result["planned"].isNull ? store.result : store.result["planned"]
                        )
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 12, trailing: 16))
                    }
                }
                if trash == nil {
                    if !store.result["conflicts"].array.isEmpty {
                        Section {
                            ForEach(store.result["conflicts"].array, id: \.self) { issue in
                                Label(issue.string, systemImage: "exclamationmark.triangle")
                            }
                            if store.canEdit && !store.result["collisions"].array.isEmpty {
                                Button("Review Overlaps") { sheet = .assignments }
                                    .disabled(!store.planWritable)
                            }
                        } header: {
                            Text("Check Limit Assignments")
                        }
                    }
                    if store.planRows.isEmpty { setup } else { limits }
                    outside
                }
                sections
            }
            .listSectionSpacing(10)
            .refreshable { await store.refresh() }

            if wide, trash == nil, let active {
                Divider()
                BudgetBreakdown(id: active, embedded: true, editing: $editingDetail)
                    .frame(maxWidth: .infinity)
            }
        }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 735 && !typeSize.isAccessibilitySize
        } action: {
            wantsWide = $0
        }
        .onChange(of: wantsWide) { updateColumns() }
        .onChange(of: editingDetail) { updateColumns() }
        .navigationTitle("Budget")
        .navigationDestination(item: $pushed) { id in BudgetBreakdown(id: id, embedded: false, editing: $editingDetail)
        }
        .sheet(item: $sheet) { route in
            switch route {
            case .account: AccountEditor()
            case .create: LimitEditor(store: store)
            case .move: MoveLimit(store: store)
            case .settings: PlanConfiguration(store: store)
            case .order: PlanOrder(store: store)
            case .assignments: AssignmentReview(rows: store.result["collisions"].array)
            }
        }
    }

    // Keep the presenting list alive while its sheet holds an unsaved draft.
    private func updateColumns() {
        guard !editingDetail, wantsWide != wide else { return }
        if wantsWide { pushed = nil } else { pushed = selection }
        wide = wantsWide
    }

    @ViewBuilder private var setup: some View {
        Section {
            if store.canEdit {
                if store.planAccounts.isEmpty {
                    Button {
                        sheet = .account
                    } label: {
                        Label("Add a \(store.currency) Account", systemImage: "plus.circle")
                    }
                }
                if store.data["categories"].array.isEmpty {
                    StartCategories()
                }
                Button {
                    sheet = .settings
                } label: {
                    Label("Period & Accounts", systemImage: "calendar")
                }
                Button {
                    sheet = .create
                } label: {
                    Label("New Limit", systemImage: "plus.circle.fill")
                }
                .disabled(store.planAccounts.isEmpty || !store.planWritable).accessibilityIdentifier("budget.newLimit")
            } else {
                ContentUnavailableView("No Limits This Period", systemImage: "calendar")
            }
        } header: {
            Text("Spending limits")
        }.disabled(!store.online)
    }

    @ViewBuilder private var limits: some View {
        Section {
            ForEach(sorted, id: \.planLimitID) { row in
                Button {
                    selection = row.planLimitID
                    if !wide { pushed = selection }
                } label: {
                    HStack {
                        SpendingLimitRow(row: row)
                        if !wide {
                            Image(systemName: "chevron.forward").font(.footnote.bold()).foregroundStyle(.tertiary)
                                .accessibilityHidden(true)
                        }
                    }.contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .alignmentGuide(.listRowSeparatorLeading) { _ in typeSize.isAccessibilitySize ? 0 : 48 }
                .accessibilityIdentifier("budget.limit." + row.planLimitID)
                .accessibilityAddTraits(wide && active == row.planLimitID ? .isSelected : [])
                .listRowBackground(
                    wide && active == row.planLimitID
                        ? Color.accentColor.opacity(0.10) : Color(uiColor: .secondarySystemGroupedBackground))
            }
        } header: {
            let layout =
                typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            layout {
                Text("Limits").font(.headline).foregroundStyle(.primary)
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                HStack(spacing: 8) {
                    if store.canEdit {
                        Button {
                            sheet = .create
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "plus.circle.fill").accessibilityHidden(true)
                                Text("New Limit")
                            }.font(.subheadline.weight(.medium))
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .keyboardShortcut("l").disabled(!store.planWritable)
                        .accessibilityIdentifier("budget.newLimit")
                    }
                    Menu {
                        Picker("Order", selection: $sort) {
                            Text("Default").tag(0)
                            Text("Least Remaining").tag(1)
                            Text("Most Spent").tag(2)
                        }
                        if store.canEdit {
                            Divider()
                            Button("Move Limit", systemImage: "arrow.left.arrow.right") { sheet = .move }
                            Button("Period & Accounts", systemImage: "calendar") { sheet = .settings }
                            Button("Order & Trash", systemImage: "slider.horizontal.3") { sheet = .order }
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle").font(.title3).frame(minWidth: 44, minHeight: 44)
                    }.accessibilityLabel("Budget options")
                }
            }.textCase(nil).buttonStyle(.borderless)
        }
    }

    @ViewBuilder private var outside: some View {
        let categories = store.result["plan"]["outside"].array
        if !categories.isEmpty {
            Section {
                ForEach(categories, id: \.self) { row in
                    NavigationLink {
                        OutsidePurchases(category: row["categoryId"].string)
                    } label: {
                        PlanValue(row.planName, row["spent"].int)
                    }
                }
            } header: {
                HStack {
                    Text("Outside budget")
                    Spacer()
                    Text(store.money(store.result["plan"]["outsideSpent"].int)).monospacedDigit()
                }
            }
        }
    }

    @ViewBuilder private var sections: some View {
        Section("Planning") {
            NavigationLink {
                PlanEnvelopes()
            } label: {
                Label("Savings & Envelopes", systemImage: "envelope.fill")
            }.badge(store.result["envelope"]["reviews"].array.count)
            NavigationLink {
                PlannedBills()
            } label: {
                Label("Scheduled", systemImage: "calendar.badge.clock")
            }
            NavigationLink {
                PlanProjects()
            } label: {
                Label("Projects", systemImage: "folder.fill")
            }
        }
    }
}

private struct StartCategories: View {
    @Environment(BudgetStore.self) private var store
    @State private var records: [JSON] = []
    var body: some View {
        if !records.isEmpty {
            PlanCommand(
                "Use Starter Categories", "square.grid.2x2",
                .array(records.map { ["kind": "category", "value": $0] }),
                message: "Add \(records.map(\.planName).joined(separator: ", ")) to this household?")
        } else {
            ProgressView().task {
                do { records = try store.evaluate("starterCategories", []).array } catch {
                    store.error = error.localizedDescription
                }
            }
        }
    }
}

private struct SpendingLimitRow: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let row: JSON

    var body: some View {
        let remaining = row["remaining"].int
        let over = remaining < 0
        let category = store.category(row["categories"][0].string)
        let available = row["available"].int
        let count = row["limits"].array.count
        HStack(spacing: 12) {
            if !size.isAccessibilitySize { CategoryIcon(category: category) }
            VStack(alignment: .leading, spacing: 6) {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        name
                        Spacer(minLength: 8)
                        status(remaining)
                    }.fixedSize(horizontal: false, vertical: true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(row.planName).font(.body.weight(.medium))
                        status(remaining)
                    }
                }
                if available > 0 {
                    ProgressView(value: min(1, max(0, Double(row["spent"].int) / Double(available))))
                        .tint(over ? Color("OverBudget") : categoryColor(category)).accessibilityHidden(true)
                }
                HStack {
                    Text("\(store.money(row["spent"].int)) of \(store.money(available))")
                        .accessibilityLabel("\(store.money(row["spent"].int)) spent of \(store.money(available))")
                    if count > 0 {
                        Spacer()
                        HStack(spacing: 4) {
                            Image(systemName: "list.bullet.indent")
                            Text("\(count)")
                        }.accessibilityElement(children: .ignore)
                            .accessibilityLabel(count == 1 ? "1 sublimit" : "\(count) sublimits")
                    }
                }.font(.footnote).foregroundStyle(Color("SupportingText"))
            }.frame(maxWidth: .infinity, alignment: .leading)
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
            .accessibilityHint("Open purchases and limit details")
    }
    private var name: some View {
        Text(row.planName).font(.body.weight(.medium)).fixedSize(horizontal: true, vertical: false)
    }
    private func status(_ value: Int) -> some View {
        Text(value < 0 ? "\(store.money(abs(value))) over" : "\(store.money(value)) left")
            .font(.subheadline.weight(.semibold)).monospacedDigit()
            .foregroundStyle(value < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
    }
}

private struct PlanOverview: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    let totals: JSON

    var body: some View {
        let left = totals["remaining"].int
        VStack(alignment: .leading, spacing: 6) {
            Text(left < 0 ? "Over budget" : "Left to spend").font(.subheadline).foregroundStyle(Color("SupportingText"))
            Text(store.money(abs(left))).font(.system(.largeTitle, design: .rounded, weight: .bold))
                .foregroundStyle(left < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
                .monospacedDigit().minimumScaleFactor(0.65).lineLimit(2)
            if totals["available"].int > 0 {
                SpendingSegments(rows: rows).padding(.vertical, 4)
            }
            spendingCaption(store, totals)
        }.padding(.vertical, 4).accessibilityElement(children: .combine)
    }
}

private struct SpendingSegments: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]

    var body: some View {
        let parts = rows.compactMap { row -> (CGFloat, CGFloat, Color)? in
            let available = CGFloat(row["available"].int)
            guard available > 0 else { return nil }
            let amount = max(0, min(available, CGFloat(row["spent"].int)))
            return (available, amount, categoryColor(store.category(row["categories"][0].string)))
        }
        Canvas { ctx, size in
            let total = parts.reduce(0) { $0 + $1.0 }
            guard total > 0 else { return }
            let gap = min(3, size.width * 0.12 / CGFloat(parts.count))
            let unit = (size.width - gap * CGFloat(parts.count - 1)) / total
            var x: CGFloat = 0
            for (limit, used, tint) in parts {
                let width = limit * unit
                let rect = CGRect(x: x, y: 0, width: width, height: size.height)
                let shape = Path(roundedRect: rect, cornerRadius: min(width / 2, 3))
                ctx.fill(shape, with: .color(tint.opacity(0.16)))
                var fill = ctx
                fill.clip(to: shape)
                fill.fill(Path(CGRect(x: x, y: 0, width: used * unit, height: size.height)), with: .color(tint))
                x += width + gap
            }
        }.frame(height: 12).accessibilityHidden(true)
    }
}

struct PlanPurchases: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON

    private func portion(_ tx: JSON) -> Int {
        let allowed = Set(row["allowed"][tx.id].array.map(\.string))
        let principal = row["principal"][tx.id].int
        let parts = tx["splits"].array
        if principal != 0 || parts.isEmpty { return tx["amount"].int + principal }
        return parts.reduce(0) { $0 + (allowed.contains($1["categoryId"].string) ? $1["amount"].int : 0) }
    }

    var body: some View {
        let ids = Set(row["transactionIds"].array.map(\.string))
        let matches = store.data["transactions"].array.filter { ids.contains($0.id) }.sorted {
            $0["date"].string > $1["date"].string
        }
        Section("Purchases") {
            if matches.isEmpty { Text("No purchases this period.").foregroundStyle(Color("SupportingText")) }
            ForEach(matches) { tx in
                NavigationLink {
                    TransactionDetail(entry: tx)
                } label: {
                    VStack(alignment: .leading) {
                        LabeledContent(tx.planText("payee", or: "Purchase")) {
                            Text(store.money(portion(tx))).monospacedDigit()
                        }
                        Text(dayLabel(tx["date"].string) + (portion(tx) == tx["amount"].int ? "" : " · Partial amount"))
                            .font(.subheadline).foregroundStyle(Color("SupportingText"))
                    }
                }
            }
        }
    }
}

private struct OutsidePurchases: View {
    @Environment(BudgetStore.self) private var store
    let category: String
    @State private var add = false
    var body: some View {
        List {
            if let row = store.result["plan"]["outside"].array.first(where: { $0["categoryId"].string == category }) {
                PlanValue("Outside budget", row["spent"].int)
                PlanPurchases(row: row)
                if store.canEdit && !category.isEmpty {
                    Button("New Limit") { add = true }.disabled(!store.planWritable)
                }
            } else {
                Text("No purchases outside the budget for this category.")
            }
        }.navigationTitle(store.planCategoryLabel(category))
            .sheet(isPresented: $add) { LimitEditor(store: store, category: category) }
    }
}

struct BudgetBreakdown: View {
    @Environment(BudgetStore.self) private var store
    let id: String
    var embedded: Bool
    @Binding var editing: Bool
    @State private var sheet: Edit?
    private enum Edit: String, Identifiable {
        case amount, budget, move, split, merge
        var id: Self { self }
    }

    private var selected: JSON? { store.planRows.first { $0.planLimitID == id } }

    var body: some View {
        List {
            if let row = selected {
                Section {
                    if embedded {
                        HStack {
                            Text(row.planName).font(.title2.bold())
                            Spacer()
                            if store.canEdit { editLimit.buttonStyle(.borderless) }
                        }.listRowSeparator(.hidden)
                    }
                    PlanOverview(rows: [row], totals: row)
                }
                amounts(row)
                SubcategoryLimits(row: row)
                PlanPurchases(row: row)
                let categories = row["categories"].array
                if categories.count > 1
                    || categories.first.map({ store.planCategoryLabel($0.string) != row.planName }) == true
                {
                    Section("Included categories") {
                        ForEach(categories, id: \.self) { category in
                            Text(store.planCategoryLabel(category.string))
                        }
                    }
                }
                if store.canEdit { controls(row) }
            } else {
                ContentUnavailableView("No Limit This Period", systemImage: "calendar")
            }
        }
        .listSectionSpacing(16)
        .modifier(PlanTitle(name: embedded ? nil : selected?.planName ?? "Details"))
        .toolbar {
            if !embedded && store.canEdit && selected != nil {
                ToolbarItem(placement: .primaryAction) { editLimit }
            }
        }
        .onChange(of: sheet) { editing = sheet != nil }
        .sheet(item: $sheet) { item in
            if let row = selected {
                switch item {
                case .budget: LimitEditor(store: store, row: row)
                case .amount: AmountException(store: store, row: row)
                case .move: MoveLimit(store: store, row: row)
                case .split: BranchLimits(store: store, category: row["categories"][0].string, merge: false)
                case .merge:
                    BranchLimits(
                        store: store, category: store.category(row["categories"][0].string).planParent(store.planStart),
                        merge: true)
                }
            }
        }
    }

    private var editLimit: some View {
        Button("Edit Limit") { sheet = .budget }
            .disabled(!store.planWritable)
            .accessibilityIdentifier("budget.editLimit")
    }

    @ViewBuilder private func amounts(_ row: JSON) -> some View {
        Section {
            if store.canEdit {
                Button {
                    sheet = .amount
                } label: {
                    HStack {
                        PlanValue(row["override"].bool ? "One-time limit" : "Limit", row["target"].int)
                        Image(systemName: "pencil")
                    }
                }.disabled(!store.planWritable)
            } else {
                PlanValue("Limit", row["target"].int)
            }
            if row["carry"].int != 0 { PlanValue("Rollover", row["carry"].int) }
            if row["moved"].int != 0 { PlanValue("Moved", row["moved"].int) }
        }
        if row["reserved"].int > 0 || row["committed"].int > 0 || row["bills"].int > 0 {
            Section("Scheduled payments") {
                PlanValue("Included in limit", row["bills"].int)
                PlanValue("Reserved", row["reserved"].int)
                PlanValue("Upcoming", row["committed"].int)
            }
        }
    }

    @ViewBuilder private func controls(_ row: JSON) -> some View {
        let root = row["categories"][0].string
        let parent = store.category(root).planParent(store.planStart)
        let children = store.data["categories"].array.filter {
            !$0["archived"].bool && $0.planParent(store.planStart) == parent
        }
        let combined = Set(
            store.planRows.filter { $0["categories"].array.count == 1 && $0["limits"].array.isEmpty }.map {
                $0["categories"][0].string
            })
        let coordinated = store.data["plans"].array.contains { event in
            event["period"].string == store.planStart && ["split", "merge", "nest"].contains(event["type"].string)
                && (event["categoryId"].string == id || event["lines"].array.contains { $0["categoryId"].string == id })
        }
        Section {
            if store.planRows.count > 1 {
                Button("Move Limit", systemImage: "arrow.left.arrow.right") { sheet = .move }
            }
            if row["override"].bool {
                PlanCommand(
                    "Restore Regular Limit", "arrow.uturn.backward",
                    ["kind": "clearOverride", "period": .string(store.planStart), "categoryId": .string(id)],
                    message: "Remove this period’s exception and use the regular limit.")
            }
            if row["categories"].array.count == 1 && row["limits"].array.isEmpty && !store.result["targets"][id].isNull
            {
                if store.data["categories"].array.contains(where: {
                    !$0["archived"].bool && $0.planParent(store.planStart) == root
                }) {
                    Button("Split Limit", systemImage: "arrow.triangle.branch") { sheet = .split }
                }
                if !parent.isEmpty && children.count > 1 && children.allSatisfy({ combined.contains($0.id) }) {
                    Button("Combine Limits", systemImage: "arrow.triangle.merge") { sheet = .merge }
                }
            }
            if !coordinated && store.planStart > store.today
                && store.result["targets"][id]["from"].string == store.planStart
            {
                PlanCommand(
                    "Cancel Scheduled Change", "xmark.circle",
                    ["kind": "clearTarget", "categoryId": .string(id), "from": .string(store.planStart)],
                    message: "Keep the earlier limit starting \(dayLabel(store.planStart)).", destructive: true)
            }
            PlanCommand(
                "End Limit", "stop.circle",
                ["kind": "endBudget", "id": .string(id), "from": .string(store.planStart)],
                message:
                    "End \(row.planName) from \(dayLabel(store.planStart)). Earlier periods and all transactions stay in place.",
                destructive: true)
        }.disabled(!store.planWritable)
    }
}

private struct PlanTitle: ViewModifier {
    let name: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let name { content.navigationTitle(name) } else { content }
    }
}
