import Charts
import SwiftUI
import UniformTypeIdentifiers

struct ExportedReport: FileDocument {
    static var readableContentTypes: [UTType] { [.commaSeparatedText] }
    var bytes: Data
    init(_ text: String) { bytes = Data(text.utf8) }
    init(configuration: ReadConfiguration) throws { bytes = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: bytes)
    }
}

struct InsightsScreen: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var filters: JSON = [:]
    @State private var selection: JSON
    @State private var editingDates = false
    private let presets = [
        ("month", "This Month"), ("lastMonth", "Last Month"),
        ("quarter", "This Quarter"), ("year", "This Year"),
    ]

    init(monthToDate: String? = nil) {
        // The spending widget links to the same through-today amount it shows.
        if let day = monthToDate {
            _selection = State(initialValue: ["start": .string(String(day.prefix(7)) + "-01"), "end": .string(day)])
        } else {
            _selection = State(initialValue: "month")
        }
    }
    @State private var filtered: JSON = .null
    @State private var editing = false
    @State private var view = "Spending"
    @State private var payee = false
    @State private var selected: Int?
    @State private var wide = false
    private var split: Bool { wide && view == "Spending" && failure == nil }
    private func spending(_ content: SpendingReport.Content) -> SpendingReport {
        SpendingReport(
            compare: filters.object.isEmpty && report["start"] == store.result["report"]["start"]
                && report["end"] == store.result["report"]["end"],
            payee: $payee, selected: $selected, result: result, content: content)
    }
    @State private var export: ExportedReport?
    @State private var showExport = false
    @State private var horizon = 30
    @State private var failure: String?
    private var result: JSON { filtered.isNull ? store.result : filtered }
    private var report: JSON { result["report"] }
    private var dateMenu: some View {
        let title = presets.first { $0.0 == selection.string }?.1 ?? "Custom"
        let dates = dayDate(report["start"].string)..<dayDate(report["end"].string)
        let subtitle = dates.formatted(.interval.year().month(.abbreviated).day())
        return Menu {
            ForEach(presets, id: \.0) { key, label in
                Button {
                    selection = .string(key)
                } label: {
                    if selection.string == key { Label(label, systemImage: "checkmark") }
                    else { Text(label) }
                }
            }
            Button {
                editingDates = true
            } label: {
                if selection.string.isEmpty { Label("Custom…", systemImage: "checkmark") }
                else { Text("Custom…") }
            }
        } label: {
            HStack(spacing: 10) {
                if !typeSize.isAccessibilitySize { Image(systemName: "calendar") }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.body.weight(.medium))
                    if failure == nil {
                        Text(subtitle).font(.subheadline).foregroundStyle(Color.budgetMuted)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.down").font(.caption.weight(.semibold))
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Date Range")
        .accessibilityValue(failure == nil ? "\(title), \(subtitle)" : title)
        .accessibilityIdentifier("insights.range")
    }
    private var options: [String] { ["Spending", "Cash flow", "Net worth", "Forecast"] }
    private var picker: some View {
        Picker("Report", selection: $view) {
            ForEach(options, id: \.self) { option in Text(option) }
        }
    }
    var body: some View {
        HStack(spacing: 0) {
            List {
                Section {
                    let periodLayout =
                        typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                        : AnyLayout(HStackLayout(spacing: 6))
                    periodLayout {
                        dateMenu
                        Button {
                            editing = true
                        } label: {
                            HStack {
                                Image(
                                    systemName: filters.object.isEmpty
                                        ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill"
                                ).font(.title3)
                                if typeSize.isAccessibilitySize { Text("Filter") }
                            }.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }.buttonStyle(.borderless).accessibilityLabel("Filter").accessibilityIdentifier(
                            "insights.filter")
                    }.listRowSeparator(.hidden)
                    if typeSize >= .xxLarge {
                        picker.pickerStyle(.menu)
                    } else {
                        picker.pickerStyle(.segmented)
                    }
                    if !filters.object.isEmpty {
                        Button("Clear Filters (\(filters.object.count))", systemImage: "xmark.circle") { filters = [:] }
                    }
                    if let failure { Text(failure).foregroundStyle(Color("SupportingText")) }
                }
                if failure == nil {
                    switch view {
                    case "Spending":
                        spending(split ? .chart : .combined)
                    case "Cash flow": FlowReport(result: result)
                    case "Net worth": WorthReport(result: result)
                    default: ForecastReport(result: result, horizon: $horizon)
                    }
                    Section {
                        Button("Export \(view) CSV", systemImage: "square.and.arrow.up") {
                            do {
                                let rows = try store.evaluate("reportCSV", [.string(view), store.data, result])
                                export = try ExportedReport(store.evaluate("encodeCSV", [rows]).string)
                                showExport = true
                            } catch { store.error = error.localizedDescription }
                        }
                    }
                }
                Section {
                    NavigationLink {
                        WealthScreen()
                    } label: {
                        Label("Assets & Debt", systemImage: "building.columns.fill")
                    }
                    if failure == nil {
                        NavigationLink {
                            SpendingPivot(result: result, filters: $filters)
                        } label: {
                            Label("Spending Pivot", systemImage: "tablecells")
                        }
                    }
                }
            }
            .listSectionSpacing(16)
            if split {
                Divider()
                List { spending(.rows) }.listSectionSpacing(16)
            }
        }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 790 && typeSize < .xxLarge
        } action: {
            wide = $0
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .navigationTitle("Insights")
        .refreshable { await store.refresh() }
        .task(
            id: JSON.array([selection, filters, .int(horizon), .string(store.today), store.data["revision"]])
        ) { load() }
        .sheet(isPresented: $editingDates) {
            CustomReportDates(report: report) { selection = $0 }
                .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $editing) { ReportFilters(filters: filters) { filters = $0 } }
        .fileExporter(
            isPresented: $showExport, document: export, contentType: .commaSeparatedText,
            defaultFilename: "Budget \(view)"
        ) { result in
            if case .failure(let error) = result { store.error = error.localizedDescription }
        }
    }
    private func load() {
        failure = nil
        var params = filters
        params["horizon"] = .int(horizon)
        do {
            filtered = try store.evaluate("calculateReport", [store.data, .string(store.today), selection, params])
        } catch {
            failure = error.localizedDescription
        }
    }
}

private struct CustomReportDates: View {
    @Environment(\.dismiss) private var dismiss
    @State private var start: Date
    @State private var end: Date
    let apply: (JSON) -> Void

    init(report: JSON, apply: @escaping (JSON) -> Void) {
        _start = State(initialValue: dayDate(report["start"].string))
        _end = State(initialValue: dayDate(report["end"].string))
        self.apply = apply
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker("From", selection: $start, displayedComponents: .date)
                    DatePicker("Through", selection: $end, displayedComponents: .date)
                } footer: {
                    if end < start { Text("Choose an end date on or after the start date.") }
                }
            }
            .navigationTitle("Custom Date Range")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        apply(["start": .string(isoDay(start)), "end": .string(isoDay(end))])
                        dismiss()
                    }.disabled(end < start)
                }
            }
        }
    }
}

private struct ReportFilters: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dismiss) var dismiss
    @State var filters: JSON
    var apply: (JSON) -> Void
    private var code: String { filters["currency"].string.isEmpty ? store.currency : filters["currency"].string }
    private func field(_ key: String) -> Binding<String> {
        Binding(
            get: { filters[key].string },
            set: { value in
                if value.isEmpty { filters.remove(key) } else { filters[key] = .string(value) }
                if key == "currency" { filters.remove("accountId") }
            })
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Currency", selection: field("currency")) {
                        Text(store.currency).tag("")
                        ForEach(
                            Set(store.data["accounts"].array.map { $0["currency"].string }).subtracting([store.currency]
                            ).sorted(), id: \.self
                        ) { Text($0) }
                    }
                    Picker("Account", selection: field("accountId")) {
                        Text("All Accounts").tag("")
                        ForEach(store.data["accounts"].array.filter { $0["currency"].string == code }) {
                            Text($0["name"].string).tag($0.id)
                        }
                    }
                    Picker("Category", selection: field("categoryId")) {
                        Text("All Categories").tag("")
                        Text("Uncategorized").tag("uncategorized")
                        ForEach(store.data["categories"].array) { Text(store.planCategoryLabel($0.id)).tag($0.id) }
                    }
                    Picker("Type", selection: field("type")) {
                        Text("All Types").tag("")
                        ForEach(["income", "expense", "transfer"], id: \.self) { Text($0.capitalized) }
                    }
                    TextField("Payee contains", text: field("payee"))
                } footer: {
                    Text(
                        "Filters apply to posted activity. Net worth and forecasts use account and currency filters."
                    )
                }
                Button("Reset Filters") { filters = [:] }
            }.navigationTitle("Report Filters").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Apply") {
                            apply(filters)
                            dismiss()
                        }
                    }
                }
        }
    }
}

private struct SpendingReport: View {
    @Environment(BudgetStore.self) var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let compare: Bool
    @Binding var payee: Bool
    @Binding var selected: Int?
    let result: JSON
    enum Content { case chart, rows, combined }
    let content: Content
    private var report: JSON { result["report"] }
    private var rows: [JSON] { report[payee ? "payees" : "categories"].array }
    private var slices: [JSON] { rows.filter { $0["amount"].int > 0 } }
    private var current: JSON? {
        guard let selected else { return nil }
        var end = 0
        for slice in slices {
            end += slice["amount"].int
            if selected < end { return slice }
        }
        return nil
    }
    private func tint(_ item: JSON) -> Color {
        categoryColor(payee ? item : store.category(item.id))
    }
    private var summary: some View {
        VStack(spacing: 4) {
            Text(current?["name"].string ?? "Net spending").font(.subheadline).foregroundStyle(Color("SupportingText"))
                .multilineTextAlignment(.center)
            Text(store.money(current?["amount"].int ?? report["expenses"].int, result["currency"].string))
                .font(.system(.title3, design: .rounded, weight: .bold))
                .monospacedDigit().minimumScaleFactor(0.8).lineLimit(2)
        }.accessibilityElement(children: .combine)
    }
    private var grouping: some View {
        Picker("Group by", selection: $payee) {
            Text("Categories").tag(false)
            Text("Payees").tag(true)
        }.onChange(of: payee) { selected = nil }
    }
    @ViewBuilder private var chart: some View {
        if !slices.isEmpty {
            Chart(slices) { part in
                SectorMark(
                    angle: .value("Spending", part["amount"].int), innerRadius: .ratio(0.73), angularInset: 1
                )
                .cornerRadius(4).foregroundStyle(tint(part))
                .opacity(current == nil || current?.id == part.id ? 1 : 0.4)
                .accessibilityLabel(part["name"].string)
                .accessibilityValue(store.money(part["amount"].int, result["currency"].string))
            }.chartAngleSelection(value: $selected).frame(
                height: typeSize.isAccessibilitySize ? 160 : (content == .chart ? 280 : 220)
            )
            .overlay {
                if typeSize < .xxLarge {
                    summary.frame(maxWidth: content == .chart ? 166 : 130, maxHeight: 104).allowsHitTesting(false)
                }
            }.padding(.vertical, 8).listRowSeparator(.hidden)
            .onChange(of: result) { selected = nil }
            if typeSize >= .xxLarge { summary.frame(maxWidth: .infinity) }
        } else if rows.isEmpty {
            Text("No matching posted expenses.").foregroundStyle(Color("SupportingText"))
        }
    }
    var body: some View {
        if content == .chart {
            Section { chart }
        } else {
            breakdown
        }
    }
    @ViewBuilder private var breakdown: some View {
        let total = slices.reduce(0.0) { $0 + $1["amount"].double }
        Section {
            if content == .combined { chart }
            if typeSize >= .xxLarge {
                grouping.pickerStyle(.menu)
            } else {
                grouping.pickerStyle(.segmented)
            }
            ForEach(rows) { item in
                NavigationLink {
                    ReportItems(items: spendingItems(item, in: report, payee: payee), title: item["name"].string)
                } label: {
                    let layout = typeSize >= .xxLarge
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                        : AnyLayout(HStackLayout(spacing: 10))
                    layout {
                        HStack(spacing: 8) {
                            Circle().fill(tint(item)).frame(width: 12, height: 12).accessibilityHidden(true)
                            Text(item["name"].string).fixedSize(horizontal: false, vertical: true)
                        }
                        if typeSize < .xxLarge { Spacer(minLength: 0) }
                        HStack(spacing: 10) {
                            if item["amount"].int > 0 && total > 0 {
                                Text((item["amount"].double / total).formatted(.percent.precision(.fractionLength(0))))
                                    .font(.subheadline).foregroundStyle(Color.budgetMuted)
                            }
                            Text(store.money(item["amount"].int, result["currency"].string))
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Color.budgetInk)
                        }
                        .monospacedDigit().layoutPriority(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        } footer: {
            if rows.contains(where: { $0["amount"].int < 0 }) {
                Text("Refunds reduce net spending. The chart and percentages use positive amounts.")
            }
        }
        if compare && !payee && !store.planRows.isEmpty {
            Section {
                DisclosureGroup("Compare Limits") {
                    ForEach(store.planRows, id: \.planLimitID) { row in
                        NavigationLink {
                            BudgetBreakdown(id: row.planLimitID, embedded: false, editing: .constant(false))
                        } label: {
                            LimitLine(item: row)
                        }
                        ForEach(row["limits"].array, id: \.self) { child in
                            NavigationLink {
                                SubcategoryDetail(ownerID: row.planLimitID, categoryID: child["categoryId"].string)
                            } label: {
                                LimitLine(item: child, nested: true)
                            }
                        }
                    }
                }
                PlanValue("Budget remaining", store.result["planned"]["remaining"].int)
                    .fontWeight(.semibold)
            }
        }
        Section {
            NavigationLink {
                ReportItems(items: report["transactions"].array, title: "Posted Activity")
            } label: {
                Text("Posted Activity")
            }
        }
    }

}

func spendingItems(_ item: JSON, in report: JSON, payee: Bool = false) -> [JSON] {
    report["transactions"].array.compactMap { row in
        guard row["type"] == "expense" else { return nil }
        if payee { return row["payee"].string == item.id ? row : nil }
        if row["splits"].array.isEmpty { return row["categoryId"].string == item.id ? row : nil }
        let parts = row["splits"].array.filter { $0["categoryId"].string == item.id }
        if parts.isEmpty { return nil }
        var copy = row
        copy["amount"] = .int(parts.reduce(0) { $0 + $1["amount"].int })
        return copy
    }
}

struct ReportItems: View {
    @Environment(BudgetStore.self) var store
    let items: [JSON]
    let title: String
    var body: some View {
        List {
            ForEach(items) { entry in
                NavigationLink {
                    TransactionDetail(entry: store.data["transactions"].array.first { $0.id == entry.id } ?? entry)
                } label: {
                    TransactionRow(entry: entry)
                }
            }
        }.accessibilityIdentifier("report.items").navigationTitle(title)
    }
}

private struct FlowReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    var body: some View {
        Section {
            CashSummary(result: result).listRowInsets(EdgeInsets())
            if !result["report"]["savingsRate"].isNull {
                LabeledContent(
                    "Savings rate",
                    value: (result["report"]["savingsRate"].double / 100).formatted(
                        .percent.precision(.fractionLength(1))))
            }
            ForEach(["income", "expense"], id: \.self) { type in
                NavigationLink {
                    ReportItems(
                        items: result["report"]["transactions"].array.filter { $0["type"].string == type },
                        title: type.capitalized)
                } label: {
                    Text(type == "income" ? "Income" : "Expenses")
                }
            }
        }
        Section("Cash flow by period") {
            ForEach(result["trend"].array.reversed(), id: \.self) { row in
                DisclosureGroup {
                    ForEach(["income", "expenses", "net"], id: \.self) { key in
                        LabeledContent(key.capitalized, value: store.money(row[key].int, result["currency"].string))
                    }
                } label: {
                    LabeledContent(
                        dayLabel(row["start"].string), value: store.money(row["net"].int, result["currency"].string))
                }
            }
        }
    }
}

private struct WorthReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @State private var showCash = false

    var body: some View {
        let trend = result["trend"].array
        let hasCash = trend.contains { !$0["cash"].isNull }
        let cashOnly = hasCash && showCash
        let metric = cashOnly ? "cash" : "netWorth"
        let name = cashOnly ? "Cash balance" : "Net worth"
        Section("\(name) by period") {
            if hasCash {
                Picker("Chart balance", selection: $showCash) {
                    Text("Net worth").tag(false)
                    Text("Cash balance").tag(true)
                }.pickerStyle(.segmented)
            }
            Chart(trend.filter { !$0[metric].isNull }, id: \.self) { row in
                LineMark(
                    x: .value("Date", dayDate(row["start"].string)),
                    y: .value(name, units(row[metric].int, result["currency"].string))
                )
                .symbol(.circle).foregroundStyle(Color.accentColor)
                .accessibilityValue(store.money(row[metric].int, result["currency"].string))
            }.chartYScale(domain: .automatic(includesZero: false)).frame(height: 170)
            ForEach(trend.reversed(), id: \.self) { row in
                LabeledContent(
                    dayLabel(row["start"].string),
                    value: row[metric].isNull
                        ? "Unavailable" : store.money(row[metric].int, result["currency"].string))
            }
            if cashOnly {
                Text("Cash includes accounts with a known or estimated balance on that date.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            NavigationLink("Review Assets & Debt") { WealthScreen() }
        }
    }
}

private struct ForecastReport: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @Binding var horizon: Int
    @State private var scenario = "scheduled"
    private var days: [JSON] { result["forecast"]["days"].array }
    private var code: String { result["currency"].string }
    var body: some View {
        Section("Forecast") {
            Picker("Horizon", selection: $horizon) {
                ForEach([7, 14, 30, 60, 90, 180, 365], id: \.self) { Text("\($0) days").tag($0) }
            }
            Picker("Projection", selection: $scenario) {
                ForEach(["scheduled", "budget", "historical"], id: \.self) { Text($0.capitalized) }
            }
            if let first = days.first { LabeledContent("Starting date", value: dayLabel(first["date"].string)) }
            LabeledContent("Starting cash", value: store.money(result["cash"].int, code))
            if days.contains(where: { !$0[scenario].isNull }) {
                Chart(days.filter { !$0[scenario].isNull }, id: \.self) { row in
                    LineMark(
                        x: .value("Day", dayDate(row["date"].string)), y: .value("Cash", units(row[scenario].int, code))
                    )
                    .interpolationMethod(.stepEnd).foregroundStyle(Color.accentColor)
                    .accessibilityValue(store.money(row[scenario].int, code))
                    RuleMark(y: .value("Zero", 0)).foregroundStyle(.secondary.opacity(0.2))
                }.chartYScale(domain: .automatic(includesZero: false)).frame(height: 172)
            } else {
                Text("Not enough history for this projection.").foregroundStyle(Color("SupportingText"))
            }
            DisclosureGroup("Daily Balances") {
                ForEach(days, id: \.self) { day in
                    LabeledContent(
                        dayLabel(day["date"].string),
                        value: day[scenario].isNull ? "Unavailable" : store.money(day[scenario].int, code))
                }
            }
        }
        Section("Scheduled payments") {
            ForEach(result["forecast"]["events"].array, id: \.self) { row in
                LabeledContent {
                    Text(store.money(row["amount"].int, code))
                } label: {
                    Text(row["name"].string)
                    Text(dayLabel(row["date"].string))
                }
            }
            NavigationLink("Manage Schedule") { PlannedBills() }
        }
    }
}
