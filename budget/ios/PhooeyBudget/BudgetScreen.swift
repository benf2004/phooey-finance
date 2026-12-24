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
                    VStack(alignment: .leading, spacing: 12) {
                        PeriodPicker().padding(.top, -6)
                        if trash == nil && !store.planRows.isEmpty {
                            // At accessibility sizes the summary can fill an entire screen.
                            if typeSize.isAccessibilitySize && store.canEdit { newLimit }
                            PlanOverview(totals: store.result["planned"].isNull ? store.result : store.result["planned"])
                        }
                    }
                    .budgetSurface()
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
                }
                if let trash {
                    Section {
                        Label("Budget in Trash", systemImage: "trash")
                        if store.canEdit {
                            PlanCommand(
                                "Restore Budget", "arrow.uturn.backward",
                                ["kind": "removePlanning", "entity": "plans", "id": trash["id"]],
                                message: "Recalculate limits from current transactions.")
                        }
                    }
                    .listRowBackground(Color.budgetCard)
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
                            Text("Limit Conflicts")
                        }
                        .listRowBackground(Color.budgetCard)
                    }
                    if store.planRows.isEmpty { setup } else { limits }
                    outside
                }
                sections
            }
            .listSectionSpacing(8)
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .contentMargins(.bottom, 24, for: .scrollContent)
            .refreshable { await store.refresh() }

            if wide, trash == nil, let active {
                Divider()
                BudgetBreakdown(id: active, embedded: true, editing: $editingDetail)
                    .frame(maxWidth: .infinity)
            }
        }
        .background(Color.budgetCanvas)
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
        }
        .listRowBackground(Color.budgetCard)
        .disabled(!store.online)
    }

    private var newLimit: some View {
        Button {
            sheet = .create
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "plus.circle.fill").accessibilityHidden(true)
                Text("New Limit")
            }
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .foregroundStyle(Color.accentColor)
        .keyboardShortcut("l")
        .disabled(!store.planWritable)
        .accessibilityIdentifier("budget.newLimit")
    }

    @ViewBuilder private var limits: some View {
        let selectedID = wide ? active : nil
        Section {
            ForEach(sorted, id: \.planLimitID) { row in
                let selected = selectedID == row.planLimitID
                Button {
                    selection = row.planLimitID
                    if !wide { pushed = selection }
                } label: {
                    HStack(spacing: 8) {
                        SpendingLimitRow(row: row)
                        if wide {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(Color.accentColor)
                                .opacity(selected ? 1 : 0)
                                .accessibilityHidden(true)
                        } else {
                            Image(systemName: "chevron.forward")
                                .font(.footnote.bold()).foregroundStyle(Color.budgetMuted)
                                .accessibilityHidden(true)
                        }
                    }
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                .alignmentGuide(.listRowSeparatorLeading) { _ in typeSize.isAccessibilitySize ? 0 : 48 }
                .accessibilityIdentifier("budget.limit." + row.planLimitID)
                .accessibilityAddTraits(selected ? .isSelected : [])
                .listRowBackground(Color.budgetCard.overlay(Color.accentColor.opacity(selected ? 0.08 : 0)))
            }
        } header: {
            let layout =
                typeSize >= .xxLarge && !typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout())
            layout {
                Text("Limits").font(.title3.bold()).foregroundStyle(Color.budgetInk)
                if typeSize < .xxLarge || typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                HStack(spacing: 8) {
                    if store.canEdit && !typeSize.isAccessibilitySize { newLimit }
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
                    }
                    .foregroundStyle(Color.accentColor)
                    .accessibilityLabel("Budget options")
                }
            }
            .textCase(nil).buttonStyle(.borderless)
            .listRowInsets(EdgeInsets())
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
                LabeledContent("Outside budget") {
                    Text(store.money(store.result["plan"]["outsideSpent"].int)).monospacedDigit()
                }
                .font(.headline).foregroundStyle(Color.budgetInk).textCase(nil)
            }
            .listRowBackground(Color.budgetCard)
        }
    }

    @ViewBuilder private var sections: some View {
        Section {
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
        } header: {
            Text("Planning").font(.title3.bold()).foregroundStyle(Color.budgetInk).textCase(nil)
        }
        .listRowBackground(Color.budgetCard)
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
    @Environment(\.budgetPreferenceRevision) private var preferences
    let row: JSON

    var body: some View {
        let _ = preferences
        let count = row["limits"].array.count
        HStack(spacing: 12) {
            if !size.isAccessibilitySize { CategoryIcon(category: store.category(row["categories"][0].string)) }
            LimitUsage(
                name: row.planName, spent: row["spent"].int, capacity: row["available"].int,
                remaining: row["remaining"].int, children: count)
        }
        .padding(.vertical, preferenceValue(store, "density") == "compact" ? 0 : 3)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Open purchases and limit details")
    }
}

// The engine can constrain a child to the room left in its parent. Its remaining
// amount must come from the engine even when the meter reflects its own spending.
struct LimitUsage: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.colorSchemeContrast) private var contrast
    let name: String?
    let spent: Int
    let capacity: Int
    let remaining: Int
    var children = 0

    private var status: some View {
        Text(remaining < 0 ? "\(store.money(abs(remaining))) over" : "\(store.money(remaining)) left")
            .font(name == nil ? .title.bold() : .subheadline.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(remaining < 0 ? Color.budgetNegative : remaining == 0 ? Color.budgetInk : Color.budgetPositive)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let name {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        Text(name).fixedSize()
                        Spacer(minLength: 8)
                        status.fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name)
                        status
                    }
                }
                .font(.headline)
                .foregroundStyle(Color.budgetInk)
            } else {
                status
            }
            if capacity > 0 {
                let ratio = max(0, min(1, CGFloat(spent) / CGFloat(capacity)))
                GeometryReader { geometry in
                    Capsule()
                        .fill(Color.budgetMuted.opacity(contrast == .increased ? 0.32 : 0.14))
                        .overlay(alignment: .leading) {
                            Capsule()
                                .fill(remaining < 0 ? Color.budgetNegative : Color.accentColor)
                                .frame(width: geometry.size.width * ratio)
                        }
                }
                .frame(height: name == nil ? 9 : 6)
                .accessibilityHidden(true)
            }
            HStack(spacing: 4) {
                Text("\(store.money(spent)) of \(store.money(capacity))")
                    .accessibilityLabel("\(store.money(spent)) spent of \(store.money(capacity))")
                    .monospacedDigit()
                if children > 0 {
                    Spacer(minLength: 0)
                    HStack(spacing: 3) {
                        Image(systemName: "list.bullet.indent")
                        Text("\(children)")
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(children == 1 ? "1 sublimit" : "\(children) sublimits")
                }
            }
            .font(name == nil ? .subheadline : .footnote)
            .foregroundStyle(Color.budgetMuted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct PlanOverview: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.colorSchemeContrast) private var contrast
    @ScaledMetric(relativeTo: .subheadline) private var ringDiameter: CGFloat = 72
    let totals: JSON
    var oneTime = false

    private var spent: Int { totals["spent"].int }
    private var available: Int { totals["available"].int }
    private var left: Int { totals["remaining"].int }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if available > 0, spent >= 0, !size.isAccessibilitySize, Double(spent) / Double(available) < 10 {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        remaining.fixedSize()
                        Spacer(minLength: 8)
                        spendingRing
                    }
                    remaining
                }
            } else {
                remaining
            }
            Divider()
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) {
                    metrics(horizontal: true)
                }
                VStack(alignment: .leading, spacing: 8) {
                    metrics(horizontal: false)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Color.budgetInk)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private var remaining: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(left < 0 ? "Over budget" : "Available")
                .font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
            Text(store.money(abs(left)))
                .font(.system(.largeTitle, design: .rounded, weight: .bold))
                .foregroundStyle(left < 0 ? Color.budgetNegative : left == 0 ? Color.budgetInk : Color.budgetPositive)
                .monospacedDigit().minimumScaleFactor(0.7).allowsTightening(true).lineLimit(2)
        }
    }

    @ViewBuilder private func metrics(horizontal: Bool) -> some View {
        metric(oneTime ? "One-time limit" : "Assigned", totals["target"].int, .leading, horizontal)
        if totals["carry"].int != 0 {
            if horizontal { Spacer(minLength: 10) }
            metric("Rollover", totals["carry"].int, .center, horizontal)
        }
        if totals["moved"].int != 0 {
            if horizontal { Spacer(minLength: 10) }
            metric("Moved", totals["moved"].int, .center, horizontal)
        }
        if horizontal { Spacer(minLength: 10) }
        let tint = spent < 0 ? Color.budgetPositive : spent == 0 ? Color.budgetInk : Color.budgetNegative
        metric(spent < 0 ? "Refunded" : "Spent", abs(spent), .trailing, horizontal, color: tint)
    }

    @ViewBuilder private func metric(
        _ label: String, _ amount: Int, _ alignment: HorizontalAlignment, _ horizontal: Bool,
        color: Color = .budgetInk
    ) -> some View {
        let title = Text(label).font(.subheadline).foregroundStyle(Color.budgetMuted)
        let value = Text(store.money(amount)).font(.headline).monospacedDigit()
            .foregroundStyle(color).minimumScaleFactor(0.75).allowsTightening(true)
        if horizontal {
            VStack(alignment: alignment, spacing: 3) {
                title
                value
            }
            .fixedSize()
        } else {
            LabeledContent { value } label: { title }
        }
    }

    private var spendingRing: some View {
        let ratio = Double(spent) / Double(available)
        let label = ratio.formatted(.percent.precision(.fractionLength(0)))
        return ZStack {
            Circle().stroke(Color.budgetMuted.opacity(contrast == .increased ? 0.32 : 0.14), lineWidth: 7)
            Circle()
                .trim(from: 0, to: min(1, ratio))
                .stroke(left < 0 ? Color.budgetNegative : Color.accentColor, style: StrokeStyle(lineWidth: 7, lineCap: .round))
                .rotationEffect(.degrees(-90))
            VStack(spacing: 0) {
                Text(label).font(.subheadline.bold()).monospacedDigit()
                Text("spent").font(.caption).foregroundStyle(Color.budgetMuted)
            }
            .lineLimit(1).minimumScaleFactor(0.75).padding(6)
        }
        .frame(width: ringDiameter, height: ringDiameter).padding(4)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label) spent of \(store.money(available))")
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
        Section {
            if matches.isEmpty { Text("No purchases this period.").foregroundStyle(Color.budgetMuted) }
            ForEach(matches) { tx in
                NavigationLink {
                    TransactionDetail(entry: tx)
                } label: {
                    let amount = portion(tx)
                    VStack(alignment: .leading, spacing: 2) {
                        TransactionRow(entry: tx, visibleAmount: amount)
                        if amount != tx["amount"].int {
                            Text("Partial amount").font(.footnote).foregroundStyle(Color.budgetMuted)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } header: {
            Text("Purchases").font(.headline).foregroundStyle(Color.budgetInk).textCase(nil)
        }
        .listRowBackground(Color.budgetCard)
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
                Text("No purchases outside the budget.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .navigationTitle(store.planCategoryLabel(category))
        .navigationBarTitleDisplayMode(.inline)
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
                            Text(row.planName).font(.title2.bold()).foregroundStyle(Color.budgetInk)
                            Spacer()
                            if store.canEdit { editLimit.buttonStyle(.borderless) }
                        }.listRowSeparator(.hidden)
                    }
                    PlanOverview(totals: row, oneTime: row["override"].bool)
                        .padding(.vertical, 8)
                    if store.canEdit {
                        Button {
                            sheet = .amount
                        } label: {
                            Label("Change Amount", systemImage: "pencil")
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .accessibilityHint("Change the assigned amount for this period.")
                        .accessibilityIdentifier("budget.editAmount")
                        .disabled(!store.planWritable)
                    }
                }
                .listRowBackground(Color.budgetCard)
                amounts(row)
                SubcategoryLimits(row: row)
                PlanPurchases(row: row)
                let categories = row["categories"].array
                if categories.count > 1
                    || categories.first.map({ store.planCategoryLabel($0.string) != row.planName }) == true
                {
                    Section("Categories") {
                        ForEach(categories, id: \.self) { category in
                            Text(store.planCategoryLabel(category.string))
                        }
                    }
                    .listRowBackground(Color.budgetCard)
                }
                if store.canEdit { controls(row) }
            } else {
                ContentUnavailableView("No Limit This Period", systemImage: "calendar")
            }
        }
        .listSectionSpacing(16)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 24, for: .scrollContent)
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
        Button {
            sheet = .budget
        } label: {
            Text("Edit Limit").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
        .disabled(!store.planWritable)
        .accessibilityIdentifier("budget.editLimit")
        .accessibilityHint("Edit categories, amounts and schedule.")
    }

    @ViewBuilder private func amounts(_ row: JSON) -> some View {
        if row["reserved"].int > 0 || row["committed"].int > 0 || row["bills"].int > 0 {
            Section("Scheduled payments") {
                PlanValue("Included in limit", row["bills"].int)
                PlanValue("Reserved", row["reserved"].int)
                PlanValue("Upcoming", row["committed"].int)
            }
            .listRowBackground(Color.budgetCard)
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
                    message: "Replace this period’s exception with the regular limit?")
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
                    "End \(row.planName) on \(dayLabel(store.planStart))? Earlier periods and all transactions stay unchanged.",
                destructive: true)
        }
        .listRowBackground(Color.budgetCard)
        .disabled(!store.planWritable)
    }
}

private struct PlanTitle: ViewModifier {
    let name: String?
    @ViewBuilder func body(content: Content) -> some View {
        if let name { content.navigationTitle(name).navigationBarTitleDisplayMode(.inline) } else { content }
    }
}
