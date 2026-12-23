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
            "balances": "Balances", "review": "Needs Review", "upcoming": "Upcoming", "recent": "Recent Activity",
            "watch": "Watchlist", "goals": "Savings Envelopes", "reminders": "Reminders",
        ][id] ?? id
    }
}
private struct HomeLayout: Codable {
    var widgets = [
        HomePart(id: "recent", visible: true), HomePart(id: "upcoming", visible: true),
        HomePart(id: "balances", visible: true), HomePart(id: "watch", visible: true),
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
    private var currentLabel: String {
        let name = store.data["settings"]["name"].string
        return store.isDemo ? "Sample Budget" : (name.isEmpty ? "Home" : name)
    }
    var body: some View {
        let panels = layout.widgets.filter(\.visible)
        // The summary and cash chart already occupy two slots on the left.
        let split = min(panels.count, (panels.count + 3) / 2)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if wide {
                    HStack(alignment: .top, spacing: 22) {
                        VStack(spacing: 16) {
                            snapshot
                            cashFlow
                            dashboard(Array(panels.dropFirst(split)))
                        }
                        .frame(maxWidth: .infinity)
                        dashboard(Array(panels.prefix(split))).frame(maxWidth: .infinity)
                    }
                } else {
                    snapshot
                    cashFlow
                    dashboard(panels)
                }
                Button("Customize Home", systemImage: "slider.horizontal.3") { editing = true }
                    .font(.subheadline.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
            }
            .frame(maxWidth: 1100).padding(.horizontal, wide ? 28 : 18).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .background(Color(uiColor: .systemGroupedBackground))
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationTitle(currentLabel)
        .navigationBarTitleDisplayMode(wide ? .large : .inline)
        .sheet(isPresented: $addingAccount) { AccountEditor() }
        .sheet(isPresented: $addingLimit) { LimitEditor(store: store) }
        .refreshable { await store.refresh() }
        .onAppear {
            if let bytes = UserDefaults.standard.data(forKey: key),
                let decoded = try? JSONDecoder().decode(HomeLayout.self, from: bytes)
            {
                layout = decoded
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
    @ViewBuilder private var cashFlow: some View {
        if !store.data["accounts"].array.isEmpty { CashSummary(result: store.result) }
    }
    private var snapshot: some View {
        VStack(alignment: .leading, spacing: 12) {
            PeriodPicker()
            if store.planRows.isEmpty {
                let needsAccount = store.planAccounts.isEmpty
                let inTrash = store.data["plans"].array.contains { $0["type"] == "trash" }
                if store.canEdit && !inTrash {
                    if needsAccount {
                        Button("Add Account", systemImage: "plus.circle") { addingAccount = true }
                            .buttonStyle(.borderedProminent).controlSize(.large).disabled(!store.planWritable)
                    } else if store.data["categories"].array.isEmpty {
                        Button("Set Up Budget", systemImage: "list.bullet") { tab = .budget }
                            .buttonStyle(.borderedProminent).controlSize(.large)
                    } else {
                        Button("New Limit", systemImage: "plus.circle") { addingLimit = true }
                            .buttonStyle(.borderedProminent).controlSize(.large).disabled(!store.planWritable)
                    }
                } else {
                    Button(
                        inTrash ? "Budget in Trash" : "No Limits This Period",
                        systemImage: inTrash ? "trash" : "calendar"
                    ) {
                        tab = .budget
                    }.frame(minHeight: 44)
                }
            } else {
                Button {
                    tab = .budget
                } label: {
                    let total = store.result["planned"]
                    let left = total["remaining"].int
                    let layout =
                        typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 16))
                        : AnyLayout(HStackLayout(spacing: 12))
                    layout {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(spacing: 5) {
                                Text(left < 0 ? "Over budget" : "Left to spend").font(.subheadline.weight(.medium))
                                Image(systemName: "chevron.forward").font(.caption.bold()).accessibilityHidden(true)
                            }.foregroundStyle(Color("SupportingText"))
                            Text(store.money(abs(left))).font(.system(.largeTitle, design: .rounded, weight: .bold))
                                .foregroundStyle(left < 0 ? Color("OverBudget") : Color("PrimaryAmount"))
                                .minimumScaleFactor(0.75).monospacedDigit().lineLimit(2)
                            spendingCaption(store, total)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                        if total["available"].int > 0 {
                            BudgetDial(rows: store.planRows, amount: total["spent"].int, limit: total["available"].int)
                        }
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityHint("Open spending limits")
            }
        }.budgetSurface()
    }

    private func heading(_ name: String) -> some View {
        HStack {
            Text(name).font(.headline).foregroundStyle(.primary)
            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Spacer()
        }.frame(minHeight: 44).contentShape(Rectangle())
    }
    @ViewBuilder private func destination(_ part: HomePart) -> some View {
        switch part.id {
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
    private func dashboard(_ panels: [HomePart]) -> some View {
        VStack(spacing: 15) {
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
        case "balances":
            LabeledContent("Cash", value: store.money(store.result["cash"].int))
            LabeledContent(
                "Net worth",
                value: store.result["netWorth"].isNull ? "Unavailable" : store.money(store.result["netWorth"].int))
        case "review":
            let rows = recent.filter { $0["review"].bool || $0["pending"].bool }
            if rows.isEmpty { Text("No pending entries this period.").foregroundStyle(Color("SupportingText")) }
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
            if rows.isEmpty { Text("No transactions this period.").foregroundStyle(Color("SupportingText")) }
            ForEach(rows) { row in
                if row.id != rows.first?.id { Divider() }
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    TransactionRow(entry: row, showDate: false)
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
            if events.isEmpty { Text("No payments due in the next 30 days.").foregroundStyle(Color("SupportingText")) }
            ForEach(events, id: \.self) { row in
                NavigationLink {
                    PlannedBills()
                } label: {
                    LabeledContent {
                        Text(store.money(row["amount"].int)).monospacedDigit().foregroundStyle(Color("PrimaryAmount"))
                    } label: {
                        Text(row["name"].string)
                        Text(dayLabel(row["date"].string))
                    }
                }.buttonStyle(.plain)
            }
        case "goals":
            ForEach(Array(store.result["envelope"]["rows"].array.prefix(part.size))) { row in
                LabeledContent(row["name"].string, value: store.money(row["balance"].int))
            }
        default:
            if reminders.isEmpty { Text("No reminders today.").foregroundStyle(Color("SupportingText")) }
            ForEach(Array(reminders.prefix(part.size))) { row in Label(row["text"].string, systemImage: "bell") }
        }
    }
}

@MainActor func spendingCaption(_ store: BudgetStore, _ totals: JSON) -> some View {
    Text("\(store.money(totals["spent"].int)) spent of \(store.money(totals["available"].int))")
        .font(.subheadline).foregroundStyle(Color("SupportingText")).fixedSize(horizontal: false, vertical: true)
}

private struct BudgetDial: View {
    @Environment(BudgetStore.self) var store
    var rows: [JSON]
    var amount: Int
    var limit: Int
    var body: some View {
        let percent = (Double(amount) / Double(max(1, limit))).formatted(.percent.precision(.fractionLength(0)))
        ZStack {
            Canvas { context, size in
                let total = rows.reduce(0.0) { $0 + max(0, $1["available"].double) }
                guard total > 0 else { return }
                let center = CGPoint(x: size.width / 2, y: size.height / 2)
                let radius = size.width / 2 - 6
                var start = -90.0
                for row in rows where row["available"].int > 0 {
                    let delta = row["available"].double / total * 360
                    let fraction = min(1, max(0, row["spent"].double / row["available"].double))
                    let color = categoryColor(store.category(row["categories"][0].string))
                    let sweep = delta - min(2, delta * 0.1)
                    for (end, opacity) in [(1.0, 0.18), (fraction, 1.0)] where end > 0 {
                        var path = Path()
                        path.addArc(
                            center: center, radius: radius, startAngle: .degrees(start),
                            endAngle: .degrees(start + sweep * end), clockwise: false)
                        context.stroke(path, with: .color(color.opacity(opacity)), lineWidth: 11)
                    }
                    start += delta
                }
            }
            Text(percent).font(.system(.headline, design: .rounded)).minimumScaleFactor(0.5).lineLimit(1).padding(15)
        }.frame(width: 88, height: 88).accessibilityElement(children: .ignore).accessibilityLabel("\(percent) spent")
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
extension View {
    func budgetSurface() -> some View {
        padding(18).background(
            Color(uiColor: .secondarySystemGroupedBackground),
            in: RoundedRectangle(cornerRadius: 22, style: .continuous))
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
