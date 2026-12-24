import Charts
import SwiftUI

func categoryColor(_ category: JSON) -> Color {
    if let color = Ledger.color(category["color"].string) { return color }
    let palette: [Color] = [.accentColor, .teal, .purple, .orange, .indigo, .pink, .cyan, .brown, .mint, .yellow]
    let name = category["name"].string.lowercased()
    if let key = Ledger.inferred[name],
        let color = [
            "house": Color.accentColor, "cart": .teal, "coffee": .orange, "car": .indigo, "heart": .pink, "zap": .brown,
            "film": .purple, "shirt": .cyan, "plane": .mint, "gift": .red,
        ][key]
    {
        return color
    }
    return palette[category.id.utf8.reduce(0) { ($0 + Int($1)) % palette.count }]
}
struct CategoryIcon: View {
    let category: JSON
    var size: CGFloat = 36
    @Environment(\.colorSchemeContrast) private var contrast
    var body: some View {
        let tint = categoryColor(category)
        let glyph =
            Ledger.symbols[category["icon"].string] ?? Ledger.symbols[
                Ledger.inferred[category["name"].string.lowercased()] ?? ""] ?? "tag.fill"
        Image(systemName: glyph)
            .font(.system(size: size * 0.44, weight: .medium)).frame(width: size, height: size)
            .foregroundStyle(contrast == .increased ? Color.primary : tint)
            .background(tint.opacity(0.13), in: Circle()).accessibilityHidden(true)
    }
}
struct PeriodPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var picking = false
    @State private var chosen = Date()
    private var start: String { store.result["period"]["start"].string }
    private var end: String { store.result["period"]["end"].string }
    private var label: String {
        let date = dayDate(start)
        let last = shifted(end, by: -1)
        if start.hasSuffix("-01") && end.hasSuffix("-01") && last.prefix(7) == start.prefix(7) {
            return date.formatted(.dateTime.month(size.isAccessibilitySize ? .abbreviated : .wide).year())
        }
        return start == last ? dayLabel(start) : date.formatted(.dateTime.month().day()) + " – " + dayLabel(last)
    }
    var body: some View {
        HStack(spacing: 4) {
            Button {
                chosen = dayDate(store.day)
                picking = true
            } label: {
                HStack(spacing: 6) {
                    Text(label).font(.headline).multilineTextAlignment(.leading)
                    Image(systemName: "chevron.down").font(.caption.bold()).foregroundStyle(.secondary)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.foregroundStyle(.primary).accessibilityHint("Choose a date")
                .accessibilityIdentifier("period.choose")
            Spacer(minLength: 0)
            Button {
                store.day = shifted(start, by: -1)
            } label: {
                Image(systemName: "chevron.backward").frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Previous period")
            Button {
                store.day = end
            } label: {
                Image(systemName: "chevron.forward").frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Next period")
        }.buttonStyle(.borderless)
            .sheet(isPresented: $picking) {
                NavigationStack {
                    ScrollView {
                        DatePicker("Period containing", selection: $chosen, displayedComponents: .date)
                            .datePickerStyle(.graphical).padding()
                        Button("Today") {
                            store.day = store.today
                            picking = false
                        }.buttonStyle(.bordered).controlSize(.large)
                    }
                    .navigationTitle("Choose Period").navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { picking = false } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") {
                                store.day = isoDay(chosen)
                                picking = false
                            }
                        }
                    }
                }.presentationDetents([.height(540), .large]).presentationDragIndicator(.visible)
            }
    }
}

private struct HomePart: Identifiable, Codable, Hashable {
    var id: String
    var visible: Bool
    var size = 4
    var label: String {
        [
            "balances": "Balances", "review": "Needs Review", "upcoming": "Upcoming payments",
            "recent": "Recent Activity", "spending": "Spending by category",
            "watch": "Watchlist", "goals": "Savings Envelopes", "reminders": "Reminders",
        ][id] ?? id
    }
}
private struct HomeLayout: Codable {
    var widgets = [
        HomePart(id: "recent", visible: true), HomePart(id: "upcoming", visible: true),
        HomePart(id: "spending", visible: true), HomePart(id: "watch", visible: true),
        HomePart(id: "balances", visible: true),
        HomePart(id: "review", visible: false), HomePart(id: "goals", visible: false),
        HomePart(id: "reminders", visible: false),
    ]
    var watch = Set<String>()
}
struct HomeScreen: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) var typeSize
    @Environment(\.budgetPreferenceRevision) var preferences
    @Binding var tab: SectionTab
    @State private var layout = HomeLayout()
    @State private var editing = false
    @State private var addingAccount = false
    @State private var addingLimit = false
    @State private var wide = false
    @State private var reminders: [JSON] = []
    private var key: String { "dashboard." + store.scope }
    private var recent: [JSON] {
        let period = store.result["period"]
        return store.data["transactions"].array.filter {
            $0["date"].string >= period["start"].string && $0["date"].string < period["end"].string
        }
        .sorted { $0["date"].string > $1["date"].string }
    }
    var body: some View {
        let panels = layout.widgets.filter(\.visible)
        let columns = dashboardColumns(panels)
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if store.data["accounts"].array.isEmpty {
                    setup
                } else if wide {
                    HStack(alignment: .top, spacing: 20) {
                        VStack(spacing: 18) {
                            balance
                            dashboard(columns.left)
                        }.frame(maxWidth: .infinity)
                        dashboard(columns.right).frame(maxWidth: .infinity)
                    }
                } else {
                    balance
                    dashboard(panels)
                }
                Button {
                    editing = true
                } label: {
                    Label("Customize Home", systemImage: "slider.horizontal.3")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                }
            }
            .frame(maxWidth: 1100).padding(.horizontal, wide ? 26 : 16).padding(.top, 6).padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .background(Color.budgetCanvas)
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationTitle("Home")
        .navigationBarTitleDisplayMode(.large)
        .modifier(HouseholdSubtitle(name: store.data["settings"]["name"].string))
        .sheet(isPresented: $addingAccount) { AccountEditor() }
        .sheet(isPresented: $addingLimit) { LimitEditor(store: store) }
        .refreshable { await store.refresh() }
        .onAppear {
            if let bytes = UserDefaults.standard.data(forKey: key),
                let decoded = try? JSONDecoder().decode(HomeLayout.self, from: bytes)
            {
                layout = decoded
                if !layout.widgets.contains(where: { $0.id == "spending" }) {
                    layout.widgets.insert(HomePart(id: "spending", visible: true), at: min(2, layout.widgets.count))
                }
            }
        }
        .task(id: "\(store.data["revision"].int)-\(preferences)-\(store.today)") { reminders = deviceReminders(store) }
        .sheet(isPresented: $editing) {
            LayoutEditor(layout: layout) { value in
                layout = value
                UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: key)
            }
        }
    }
    private var balance: some View {
        VStack(spacing: 12) {
            HomeBalance { tab = .budget }
            if store.planRows.isEmpty && store.canEdit {
                let trash = store.data["plans"].array.contains { $0["type"] == "trash" }
                if trash {
                    Button("Budget in Trash", systemImage: "trash") { tab = .budget }.frame(minHeight: 44)
                } else if store.planAccounts.isEmpty {
                    addAccount
                } else if store.data["categories"].array.isEmpty {
                    Button("Set Up Budget", systemImage: "list.bullet") { tab = .budget }.frame(minHeight: 44)
                } else {
                    Button("New Limit", systemImage: "plus.circle") { addingLimit = true }
                        .buttonStyle(.bordered).controlSize(.large).disabled(!store.planWritable)
                }
            }
        }
    }

    private var addAccount: some View {
        Button("Add Account", systemImage: "plus.circle") { addingAccount = true }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(!store.planWritable)
    }

    private var setup: some View {
        FirstAccountPrompt { addingAccount = true }.budgetSurface()
    }

    private func heading(_ name: String) -> some View {
        HStack {
            Text(name).font(.title3.bold()).foregroundStyle(.primary)
            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Spacer()
        }.frame(minHeight: 44).contentShape(Rectangle())
    }
    @ViewBuilder private func destination(_ part: HomePart) -> some View {
        switch part.id {
        case "spending":
            Button {
                tab = .insights
            } label: {
                heading(part.label)
            }
        case "recent":
            NavigationLink {
                TransactionRegister()
            } label: {
                heading(part.label)
            }
        case "balances":
            Button {
                tab = .accounts
            } label: {
                heading(part.label)
            }
        case "watch":
            Button {
                tab = .budget
            } label: {
                heading(part.label)
            }
        case "upcoming":
            NavigationLink {
                PlannedBills()
            } label: {
                heading(part.label)
            }
        case "goals":
            NavigationLink {
                PlanEnvelopes()
            } label: {
                heading(part.label)
            }
        default: Text(part.label).font(.headline).frame(minHeight: 44)
        }
    }
    // Approximate heights in rows so the default columns stay balanced
    // without measuring every transaction on each scroll.
    private func dashboardColumns(_ panels: [HomePart]) -> (left: [HomePart], right: [HomePart]) {
        var left = [HomePart](), right = [HomePart]()
        var difference = 6 // Opening chart on the left
        for panel in panels {
            let rows = panel.id == "balances" ? 3 : panel.size + (panel.id == "spending" ? 5 : 1)
            if difference >= 0 {
                right.append(panel)
                difference -= rows
            } else {
                left.append(panel)
                difference += rows
            }
        }
        return (left, right)
    }

    private func dashboard(_ panels: [HomePart]) -> some View {
        VStack(spacing: 18) {
            ForEach(panels) { part in
                VStack(alignment: .leading, spacing: 10) {
                    destination(part).buttonStyle(.plain).padding(.top, -9)
                    widget(part)
                }.frame(maxWidth: .infinity, alignment: .leading).budgetSurface()
            }
        }
    }
    @ViewBuilder private func widget(_ part: HomePart) -> some View {
        switch part.id {
        case "spending": HomeSpending(count: part.size)
        case "balances":
            LabeledContent("Cash", value: store.money(store.result["cash"].int))
            LabeledContent(
                "Net worth",
                value: store.result["netWorth"].isNull ? "Unavailable" : store.money(store.result["netWorth"].int))
        case "review":
            let rows = recent.filter { $0["review"].bool || $0["pending"].bool }
            if rows.isEmpty { Text("Nothing pending").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(rows.prefix(part.size))) { row in
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    TransactionRow(entry: row)
                }.buttonStyle(.plain)
            }
            NavigationLink("Transfer Matches") { TransferMatchesScreen() }.frame(minHeight: 44)
            NavigationLink("Pending & Duplicates") { MatchReview() }.frame(minHeight: 44)
        case "recent":
            let rows = Array(recent.prefix(part.size))
            if rows.isEmpty { Text("No transactions this period").foregroundStyle(Color("SupportingText")) }
            ForEach(rows) { row in
                if row.id != rows.first?.id { Divider() }
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    TransactionRow(entry: row, showDate: true)
                }.buttonStyle(.plain)
            }
        case "watch":
            let rows = Array(
                store.planRows.filter { layout.watch.isEmpty || layout.watch.contains($0.planLimitID) }.prefix(
                    part.size))
            if rows.isEmpty { Text("No limits selected").foregroundStyle(Color("SupportingText")) }
            ForEach(rows, id: \.planLimitID) { row in
                NavigationLink {
                    BudgetBreakdown(id: row.planLimitID, embedded: false, editing: .constant(false))
                } label: {
                    HStack {
                        CategoryIcon(category: store.category(row["categories"][0].string), size: 32)
                        Text(row.planName)
                        Spacer()
                        let left = row["remaining"].int
                        Text(left < 0 ? "\(store.money(abs(left))) over" : "\(store.money(left)) left")
                            .font(.subheadline.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(left < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        case "upcoming":
            let events = Array(
                store.result["forecast"]["events"].array.sorted { $0["date"].string < $1["date"].string }.prefix(
                    part.size))
            if events.isEmpty {
                NavigationLink {
                    PlannedBills()
                } label: {
                    Label("No payments in the next 30 days", systemImage: "calendar.badge.checkmark")
                        .font(.subheadline).foregroundStyle(Color.budgetMuted).frame(minHeight: 44)
                }.buttonStyle(.plain)
            }
            ForEach(events, id: \.self) { row in
                NavigationLink {
                    PlannedBills()
                } label: {
                    LabeledContent {
                        let amount = row["amount"].int
                        Text((amount > 0 ? "+" : "") + store.money(amount)).monospacedDigit().fontWeight(.semibold)
                            .foregroundStyle(amount < 0 ? Color.budgetNegative : Color.budgetPositive)
                    } label: {
                        Text(row["name"].string)
                        Text(dayLabel(row["date"].string))
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        case "goals":
            ForEach(Array(store.result["envelope"]["rows"].array.prefix(part.size))) { row in
                LabeledContent(row["name"].string, value: store.money(row["balance"].int))
            }
        default:
            if reminders.isEmpty { Text("No reminders today").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(reminders.prefix(part.size))) { row in Label(row["text"].string, systemImage: "bell") }
        }
    }
}

@MainActor func spendingCaption(_ store: BudgetStore, _ totals: JSON) -> some View {
    Text("\(store.money(totals["spent"].int)) spent of \(store.money(totals["available"].int))")
        .font(.subheadline).foregroundStyle(Color("SupportingText")).fixedSize(horizontal: false, vertical: true)
}

private struct HouseholdSubtitle: ViewModifier {
    let name: String
    @ViewBuilder func body(content: Content) -> some View {
        if #available(iOS 26.0, *) { content.navigationSubtitle(name) } else { content }
    }
}

struct CashSummary: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @State private var selectedStart: String?
    var body: some View {
        let selected = result["trend"].array.first { $0["start"].string == selectedStart }
        let report = selected ?? result["report"]
        VStack(alignment: .leading, spacing: 15) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { numbers(report, horizontal: true) }
                VStack(alignment: .leading, spacing: 10) { numbers(report) }
            }
            if !result["trend"].array.allSatisfy({ $0["income"].int == 0 && $0["expenses"].int == 0 }) {
                Chart {
                    ForEach(result["trend"].array, id: \.self) { point in
                        ForEach(["income", "expenses"], id: \.self) { key in
                            BarMark(
                                x: .value("Period", String(point["start"].string)),
                                y: .value("Amount", units(point[key].int, result["currency"].string))
                            )
                            .position(by: .value("Series", key))
                            .foregroundStyle(key == "income" ? Color.accentColor : Color.orange)
                            .cornerRadius(4)
                            .opacity(selectedStart == nil || point["start"].string == selectedStart ? 1 : 0.32)
                            .accessibilityLabel("\(dayLabel(point["start"].string)), \(key)")
                            .accessibilityValue(store.money(point[key].int, result["currency"].string))
                        }
                    }
                }
                .chartXSelection(value: $selectedStart)
                .chartGesture { proxy in
                    SpatialTapGesture().onEnded { point in
                        proxy.selectXValue(at: point.location.x)
                    }
                }
                .accessibilityIdentifier("cash.chart")
                .chartYAxis(.hidden)
                .chartXAxis {
                    AxisMarks { value in
                        AxisValueLabel {
                            if let key = value.as(String.self) {
                                Text(
                                    dayDate(key).formatted(
                                        store.data["settings"]["schedule"]["unit"].string == "month"
                                            ? .dateTime.month(.abbreviated) : .dateTime.month(.narrow).day()))
                            }
                        }
                    }
                }.frame(height: 128)
                if let selected {
                    Button {
                        selectedStart = nil
                    } label: {
                        HStack {
                            Text(
                                "\(dayLabel(selected["start"].string)) – \(dayLabel(shifted(selected["end"].string, by: -1)))"
                            )
                            .font(.subheadline.weight(.medium))
                            Spacer()
                            Image(systemName: "xmark.circle.fill").symbolRenderingMode(.hierarchical)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.borderless).accessibilityHint("Clear chart selection").accessibilityIdentifier(
                        "cash.clearSelection")
                }
            }
        }.budgetSurface().onChange(of: result) { selectedStart = nil }
    }
    @ViewBuilder private func numbers(_ report: JSON, horizontal: Bool = false) -> some View {
        ForEach(["income", "expenses", "net"], id: \.self) { key in
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 4) {
                    if key != "net" {
                        Image(systemName: key == "income" ? "arrow.down.left" : "arrow.up.right").foregroundStyle(
                            key == "income" ? Color.accentColor : Color.orange)
                    }
                    Text(key.capitalized).foregroundStyle(Color("SupportingText"))
                }.font(.caption.weight(.medium))
                Text(store.money(report[key].int, result["currency"].string)).font(.subheadline.weight(.semibold))
                    .monospacedDigit()
            }.fixedSize(horizontal: horizontal, vertical: true)
                .accessibilityElement(children: .combine)
            if horizontal && key != "net" { Spacer(minLength: 0) }
        }
    }
}
private struct LayoutEditor: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dismiss) var dismiss
    @State var layout: HomeLayout
    var save: (HomeLayout) -> Void
    var body: some View {
        NavigationStack {
            List {
                Section("Sections") {
                    ForEach($layout.widgets) { $item in
                        VStack {
                            Toggle(item.label, isOn: $item.visible)
                            if item.visible && item.id != "balances" {
                                Picker("Items", selection: $item.size) {
                                    ForEach([2, 4, 8, 12], id: \.self) { Text(String($0)) }
                                }.pickerStyle(.segmented)
                            }
                        }
                    }.onMove { layout.widgets.move(fromOffsets: $0, toOffset: $1) }
                }
                Section("Watchlist") {
                    ForEach(store.planRows, id: \.planLimitID) { row in
                        Toggle(
                            row.planName,
                            isOn: Binding(
                                get: { layout.watch.contains(row.planLimitID) },
                                set: { value in
                                    if value {
                                        layout.watch.insert(row.planLimitID)
                                    } else {
                                        layout.watch.remove(row.planLimitID)
                                    }
                                }))
                    }
                }
            }
            .navigationTitle("Customize Home").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { EditButton() }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        save(layout)
                        dismiss()
                    }
                }
            }
        }
    }
}
