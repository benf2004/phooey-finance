import SwiftUI

private struct TransactionSymbol: View {
    @Environment(BudgetStore.self) private var store
    let entry: JSON
    var size: CGFloat

    var body: some View {
        let transfer = entry.ledgerType == "transfer"
        let split = !entry["splits"].array.isEmpty
        let category = store.category(entry["categoryId"].string)
        if !transfer && !split && !category.isNull {
            CategoryIcon(category: category, size: size)
        } else {
            let tint = transfer ? Color.budgetInk : Color.budgetMuted
            let icon = transfer ? "arrow.left.arrow.right" : split ? "arrow.triangle.branch" : "tag"
            Image(systemName: icon)
                .font(.system(size: size * 0.44, weight: .medium))
                .frame(width: size, height: size)
                .foregroundStyle(tint)
                .background(tint.opacity(0.1), in: Circle())
                .accessibilityHidden(true)
        }
    }
}

private struct SignedAmount: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var preferences
    let amount: Int
    let currency: String
    var neutral = false
    var includeCode = false
    var isDailyNet = false
    private var tint: Color {
        if isDailyNet { return .budgetMuted }
        if neutral || amount == 0 { return .budgetInk }
        return amount > 0 ? .budgetPositive : .budgetNegative
    }

    var body: some View {
        let _ = preferences
        let value = store.money(amount, currency.isEmpty ? store.currency : currency)
        let code = includeCode && !value.contains(currency) ? " \(currency)" : ""
        let direction = amount == 0 ? "" : amount > 0 ? "Inflow, " : "Outflow, "
        let prefix = isDailyNet ? "Net " : ""
        Text(prefix + (amount > 0 ? "+" : "") + value + code)
            .accessibilityLabel(direction + value + code)
            .monospacedDigit()
            .foregroundStyle(tint)
            .minimumScaleFactor(0.75)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct TransactionRow: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.budgetPreferenceRevision) private var preferences
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 40
    let entry: JSON
    var visibleAmount: Int? = nil
    var showDate = true
    private var status: String {
        [
            entry["transferOrigin"]["automatic"].bool ? "Linked automatically" : "",
            entry["pending"].bool ? "Pending" : "", entry["review"].bool ? "Needs review" : "",
            entry["excluded"].bool ? "Excluded" : "", entry.ledgerType == "refund" ? "Refund" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    private var date: String {
        let key = entry["date"].string
        guard !key.isEmpty else { return "" }
        if key.prefix(4) != store.today.prefix(4) { return dayLabel(key) }
        return dayDate(key).formatted(.dateTime.month(.abbreviated).day())
    }
    private var category: String {
        if entry.ledgerType == "transfer" { return "Transfer" }
        if !entry["splits"].array.isEmpty { return "Split" }
        return store.category(entry["categoryId"].string)["name"].string
    }
    private var title: String {
        let name = entry["payee"].string.ledgerTrim
        return name.isEmpty ? entry.ledgerType.capitalized : name
    }
    private func description(_ account: String) -> some View {
        let metadata = [category, account].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .font(.body.weight(.semibold))
                .foregroundStyle(Color.budgetInk)
                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
            if !metadata.isEmpty {
                Group {
                    if textSize.isAccessibilitySize || account.isEmpty || entry.ledgerType == "transfer"
                        || !entry["splits"].array.isEmpty {
                        Text(metadata)
                    } else {
                        ViewThatFits(in: .horizontal) {
                            Text(metadata).fixedSize()
                            Text(account).lineLimit(2)
                        }
                    }
                }
                .font(.subheadline)
                .foregroundStyle(Color.budgetMuted)
                .accessibilityLabel(metadata)
            }
            if !status.isEmpty {
                Text(status).font(.footnote.weight(.medium)).foregroundStyle(Color.budgetMuted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        let account = store.account(entry["accountId"].string)
        let amount = visibleAmount ?? entry["amount"].int
        let _ = preferences
        let compact = preferenceValue(store, "density") == "compact"
        let stacked = textSize >= .xxLarge || amount.magnitude >= 100_000_000
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 5))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 10))
        HStack(spacing: 12) {
            if !textSize.isAccessibilitySize {
                TransactionSymbol(entry: entry, size: compact ? 32 : iconSize)
            }
            layout {
                description(account["name"].string)
                VStack(alignment: stacked ? .leading : .trailing, spacing: 3) {
                    SignedAmount(
                        amount: amount, currency: account["currency"].string,
                        neutral: entry.ledgerType == "transfer")
                        .font(.body.weight(.semibold))
                    if showDate && !date.isEmpty {
                        Text(date)
                            .font(.subheadline)
                            .foregroundStyle(Color.budgetMuted)
                            .accessibilityLabel(dayLabel(entry["date"].string))
                    }
                }
                .layoutPriority(1)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, compact ? 1 : 6)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct TransactionDetail: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let entry: JSON
    @State private var editing = false
    @State private var finding: TransferRequest?
    @State private var duplicate = false
    @State private var trash = false
    @State private var posting = false
    @State private var error: String?
    @State private var base: JSON = .null
    private var rows: [JSON] { store.data["transactions"].array }
    private var row: JSON { rows.first(where: { $0.id == entry.id }) ?? entry }
    private var unit: String { store.account(row["accountId"].string)["currency"].string }
    private var related: [JSON] {
        let row = self.row
        return rows.filter { t in
            guard t.id != row.id else { return false }
            return (!row["paymentId"].isNull && t["paymentId"] == row["paymentId"])
                || t["refundOf"].string == row.id || row["refundOf"].string == t.id
        }
    }
    private var canChange: Bool {
        store.canEdit && store.online && rows.contains(where: { $0.id == entry.id })
    }
    private var summary: some View {
        let amount = row["amount"].int
        let status = [
            row["pending"].bool ? "Pending" : "", row["review"].bool ? "Needs review" : "",
            row["excluded"].bool ? "Excluded" : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(spacing: 8) {
            TransactionSymbol(entry: row, size: 54)
            if !row["payee"].string.ledgerTrim.isEmpty {
                Text(row["payee"].string).font(.title3.weight(.semibold)).foregroundStyle(Color.budgetInk)
            }
            SignedAmount(amount: amount, currency: unit, neutral: row.ledgerType == "transfer")
                .font(.largeTitle.bold())
            Text("\(row.ledgerType.capitalized) · \(dayLabel(row["date"].string))")
                .font(.subheadline).foregroundStyle(Color.budgetMuted)
            if !status.isEmpty {
                Text(status).font(.subheadline.weight(.medium))
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
    private func detailField(_ title: String, value: String) -> some View {
        LabeledContent(title) {
            Text(value).foregroundStyle(Color.budgetMuted)
        }
    }
    var body: some View {
        List {
            Section {
                summary
            }
            .listRowBackground(Color.clear)
            Section {
                detailField("Account", value: store.account(row["accountId"].string)["name"].string)
                if row["splits"].array.isEmpty && row["type"].string != "transfer" {
                    let name = store.category(row["categoryId"].string)["name"].string
                    detailField("Category", value: name.isEmpty ? "Uncategorized" : name)
                }
                if unit != store.currency {
                    detailField("Base amount", value: base.isNull ? "Rate unavailable" : store.money(base.int))
                }
                if !row["originalAmount"].isNull {
                    detailField(
                        "Original amount", value: store.money(row["originalAmount"].int, row["originalCurrency"].string)
                    )
                }
                if !row["tags"].array.isEmpty { detailField("Tags", value: row["tags"].ledgerText) }
                if !row["note"].string.isEmpty { Text(row["note"].string).textSelection(.enabled) }
            }
            if !row["splits"].array.isEmpty {
                Section("Splits") {
                    ForEach(Array(row["splits"].array.enumerated()), id: \.offset) { _, part in
                        VStack(alignment: .leading, spacing: 4) {
                            detailField(
                                store.category(part["categoryId"].string)["name"].string,
                                value: store.money(part["amount"].int, unit))
                            if !part["note"].string.isEmpty { Text(part["note"].string).font(.subheadline) }
                            if !part["tags"].array.isEmpty {
                                Text(part["tags"].ledgerText).font(.caption).foregroundStyle(Color.budgetMuted)
                            }
                        }
                    }
                }
            }
            if rows.contains(where: { $0.id == entry.id }) {
                TransferSections(finding: $finding, entry: row)
            }
            let keys = ["rawPayee", "groupId", "source", "method", "time", "location", "reference", "occurrence"]
                .filter { !row[$0].string.isEmpty && ($0 != "rawPayee" || row[$0] != row["payee"]) }
            let link = URL(string: row["url"].string).flatMap { url in
                ["http", "https"].contains(url.scheme?.lowercased() ?? "") ? url : nil
            }
            if !keys.isEmpty || link != nil {
                Section {
                    ForEach(keys, id: \.self) { key in
                        let labels = [
                            "rawPayee": "Original payee", "groupId": "Group", "occurrence": "Scheduled payment",
                        ]
                        let billID = row[key].string.components(separatedBy: ":").first
                        let bill = store.data["bills"].array.first { $0.id == billID }
                        let value = key == "occurrence" ? bill?["name"].string ?? "Matched" : row[key].string
                        detailField(labels[key] ?? key.capitalized, value: value).textSelection(.enabled)
                    }
                    if let link { Link(link.absoluteString, destination: link) }
                }
            }
            if !related.isEmpty {
                Section("Linked transactions") {
                    ForEach(related) { other in
                        NavigationLink {
                            TransactionDetail(entry: other)
                        } label: {
                            TransactionRow(entry: other)
                        }
                    }
                }
            }
            if canChange {
                Section {
                    if row["transferId"].isNull && row["pending"].bool {
                        Button("Mark as Posted", systemImage: "checkmark.circle") { posting = true }
                    }
                    if row["type"].string != "transfer" {
                        Button("Duplicate", systemImage: "doc.on.doc") { duplicate = true }
                    }
                    Button("Move to Trash", systemImage: "trash", role: .destructive) { trash = true }
                }
                .disabled(store.busy)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(16)
        .contentMargins(.bottom, 60, for: .scrollContent)
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canChange && row["transferId"].isNull {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit") { editing = true }
                        .accessibilityLabel("Edit Transaction")
                        .accessibilityIdentifier("transaction.edit").disabled(store.busy)
                }
            }
        }
        .task(id: row) {
            if unit != store.currency { base = (try? store.evaluate("baseValue", [store.data, row])) ?? .null }
        }
        .sheet(item: $finding) { TransferPicker(request: $0) }
        .sheet(isPresented: $editing) { TransactionEditor(entry: row) }
        .sheet(isPresented: $duplicate) { TransactionEditor(prefill: row) }
        .confirmationDialog("Move to Trash?", isPresented: $trash, titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) {
                save(["kind": "trashRows", "ids": [.string(row.id)]], close: true)
            }
        } message: {
            if !row["transferId"].isNull {
                Text("This includes both sides of the transfer.")
            } else if !row["paymentId"].isNull {
                Text("All contributions move to the trash.")
            }
        }
        .confirmationDialog(
            "Include this pending transaction in your balance?", isPresented: $posting, titleVisibility: .visible
        ) {
            Button("Mark as Posted") { save(["kind": "resolvePending", "id": .string(row.id)]) }
        }
        .ledgerError($error)
    }
    private func save(_ action: JSON, close: Bool = false) {
        Task {
            do {
                try await store.save(action)
                if close { dismiss() }
            } catch { self.error = error.localizedDescription }
        }
    }
}

struct RegisterFilter: Equatable {
    var account = "", category = "", status = "", currency = "", type = "", start = "", end = ""
    var sort = "Newest"
    func amount(_ row: JSON) -> Int? {
        if category.isEmpty { return row["amount"].int }
        if category == "uncategorized" {
            return row["categoryId"].isNull && row["splits"].array.isEmpty && row["type"].string == "expense"
                ? row["amount"].int : nil
        }
        if row["splits"].array.isEmpty { return row["categoryId"].string == category ? row["amount"].int : nil }
        let selected = row["splits"].array.filter { $0["categoryId"].string == category }
        return selected.isEmpty ? nil : selected.reduce(0) { $0 + $1["amount"].int }
    }
    func accepts(_ row: JSON) -> Bool {
        if !account.isEmpty && row["accountId"].string != account { return false }
        if !type.isEmpty && row.ledgerType != type { return false }
        if !start.isEmpty && row["date"].string < start { return false }
        if !end.isEmpty && row["date"].string > end { return false }
        if status == "Pending" && !row["pending"].bool { return false }
        if status == "Posted" && row["pending"].bool { return false }
        if status == "Needs review" && !row["review"].bool { return false }
        if status == "Excluded" && !row["excluded"].bool { return false }
        return amount(row) != nil
    }
}

// The rows are already sorted. Keep that order, and total only the amounts
// shown (a category filter can select a subset of a split purchase).
struct RegisterDay: Identifiable {
    let id: String
    private(set) var rows = [JSON]()
    private(set) var net = [String: Int]()

    static func sections(rows: [JSON], currency: (JSON) -> String, amount: (JSON) -> Int) -> [RegisterDay] {
        var days = [RegisterDay]()
        var indices = [String: Int]()
        for row in rows {
            let date = row["date"].string
            let index = indices[date] ?? days.count
            if index == days.count {
                indices[date] = index
                days.append(RegisterDay(id: date))
            }
            days[index].rows.append(row)
            days[index].net[currency(row), default: 0] += amount(row)
        }
        return days
    }
}

private struct RegisterDayHeader: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @ScaledMetric(relativeTo: .body) private var disclosureInset: CGFloat = 22
    let day: RegisterDay
    let selecting: Bool
    private var date: String {
        if day.id == store.today { return "Today" }
        if day.id == shifted(store.today, by: -1) { return "Yesterday" }
        if day.id.prefix(4) != store.today.prefix(4) { return dayLabel(day.id) }
        return dayDate(day.id).formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout {
            Text(date)
                .font(.headline)
                .foregroundStyle(Color.budgetInk)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(dayLabel(day.id))
            VStack(alignment: size >= .xxLarge ? .leading : .trailing, spacing: 2) {
                ForEach(day.net.keys.sorted(), id: \.self) { unit in
                    SignedAmount(
                        amount: day.net[unit] ?? 0, currency: unit, includeCode: day.net.count > 1, isDailyNet: true
                    )
                    .font(.subheadline.weight(.semibold))
                }
            }
            .padding(.trailing, selecting || size >= .xxLarge ? 0 : disclosureInset)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Net of displayed transactions")
            .accessibilityValue(
                day.net.keys.sorted().map { store.money(day.net[$0] ?? 0, $0) + " " + $0 }.joined(separator: ", ")
            )
        }
        .textCase(nil)
        .padding(.bottom, 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("transactions.day." + day.id)
    }
}

private enum RegisterTool: Hashable {
    case spreadsheet, templates, review, history, trash, files, transfers
}

struct TransactionRegister: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    @State private var filter: RegisterFilter
    @State private var search = ""
    @State private var readingInset: CGFloat?
    @State private var tool: RegisterTool?
    @State private var filtering = false
    @State private var adding = false
    @State private var selecting = false
    @State private var selected = Set<String>()
    @State private var batch = false
    @State private var categorize: JSON?
    private var refunded: Set<String> {
        Set(store.data["transactions"].array.compactMap { $0["refundOf"].isNull ? nil : $0["refundOf"].string })
    }
    @State private var deleting = false
    @State private var error: String?
    init(accountID: String = "") { _filter = State(initialValue: RegisterFilter(account: accountID)) }
    private var rows: [JSON] {
        let text = search.ledgerTrim
        let filtered = store.data["transactions"].array.filter { row in
            guard filter.accepts(row) else { return false }
            if !filter.currency.isEmpty && store.account(row["accountId"].string)["currency"].string != filter.currency
            {
                return false
            }
            if text.isEmpty { return true }
            let categories = (row["splits"].array + [row]).map {
                store.category($0["categoryId"].string)["name"].string
            }
            let fields = ["payee", "rawPayee", "note", "groupId", "reference", "location"].map { row[$0].string }
            return (categories + fields + [row["tags"].ledgerText]).contains {
                $0.localizedCaseInsensitiveContains(text)
            }
        }
        switch filter.sort {
        case "Oldest": return filtered.sorted { $0["date"].string < $1["date"].string }
        case "Payee":
            return filtered.sorted {
                $0["payee"].string.localizedStandardCompare($1["payee"].string) == .orderedAscending
            }
        case "Amount": return filtered.sorted { (filter.amount($0) ?? 0) > (filter.amount($1) ?? 0) }
        default: return filtered.sorted { $0["date"].string > $1["date"].string }
        }
    }
    private func currency(for row: JSON) -> String {
        let code = store.account(row["accountId"].string)["currency"].string
        return code.isEmpty ? store.currency : code
    }

    @ViewBuilder private func registerRows(_ rows: [JSON], linked: Set<String>, showDate: Bool) -> some View {
        ForEach(rows) { row in
            let transaction = TransactionRow(entry: row, visibleAmount: filter.amount(row), showDate: showDate)
            if selecting {
                Button {
                    if !selected.insert(row.id).inserted { selected.remove(row.id) }
                } label: {
                    HStack {
                        Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(Color.accentColor)
                            .accessibilityHidden(true)
                        transaction
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
            } else {
                NavigationLink {
                    TransactionDetail(entry: row)
                } label: {
                    transaction
                }
                .accessibilityIdentifier("transactions.row." + row.id)
                .swipeActions(edge: .leading, allowsFullSwipe: false) {
                    if canCategorize(row, refunded: linked) {
                        Button("Category", systemImage: "tag.fill") { categorize = row }.tint(Color.accentColor)
                    }
                }
            }
        }
        .listRowBackground(Color.budgetCard)
    }

    private var filtered: Bool { filter != RegisterFilter() || !search.isEmpty }

    private func countLabel(_ count: Int) -> some View {
        let matches = count == 1 ? "1 transaction" : "\(count) transactions"
        return Text(selecting ? "\(selected.count) selected" : matches)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.budgetMuted)
            .frame(maxWidth: .infinity, alignment: selecting || filtered ? .leading : .center)
            .listRowBackground(Color.clear)
    }

    private var noTransactions: some View {
        ContentUnavailableView {
            Label(filtered ? "No Results" : "No Transactions", systemImage: filtered ? "magnifyingglass" : "receipt")
        } description: {
            if filtered { Text("Try another search or clear your filters.") }
        } actions: {
            if filtered {
                Button(filter == RegisterFilter() ? "Clear Search" : search.isEmpty ? "Clear Filters" : "Clear All") {
                    filter = RegisterFilter()
                    search = ""
                }
                .controlSize(.large).buttonStyle(.bordered)
                .accessibilityIdentifier("register.clear")
            } else if store.canEdit {
                Button("Add Transaction") { adding = true }
                    .controlSize(.large).buttonStyle(.borderedProminent)
            }
        }
        .listRowBackground(Color.clear)
    }

    var body: some View {
        let list = rows
        let linked = refunded
        List {
            if list.isEmpty {
                noTransactions
            } else {
                if selecting || filtered { countLabel(list.count) }
                if filter.sort == "Newest" || filter.sort == "Oldest" {
                    let days = RegisterDay.sections(rows: list, currency: currency(for:)) {
                        filter.amount($0) ?? 0
                    }
                    ForEach(days) { day in
                        Section {
                            registerRows(day.rows, linked: linked, showDate: false)
                        } header: {
                            RegisterDayHeader(day: day, selecting: selecting)
                        }
                    }
                } else {
                    Section { registerRows(list, linked: linked, showDate: true) }
                }
                if !selecting && !filtered { countLabel(list.count) }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(12)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 40, for: .scrollContent)
        .contentMargins(.horizontal, readingInset, for: .scrollContent)
        .onGeometryChange(for: CGFloat?.self) { proxy in
            let width = proxy.size.width
            return width > 920 ? (width - 860) / 2 : nil
        } action: { readingInset = $0 }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(size.isAccessibilitySize ? "Activity" : "Transactions")
        .navigationBarTitleDisplayMode(.large)
        .searchable(
            text: $search, placement: .navigationBarDrawer(displayMode: .always),
            prompt: size.isAccessibilitySize ? "Search" : "Payee, category, note or tag")
        .toolbar { commands(list) }
        .navigationDestination(item: $tool) { item in
            switch item {
            case .transfers: TransferMatchesScreen()
            case .spreadsheet: LedgerSpreadsheet(rows: list, accountID: filter.account)
            case .templates: TransactionTemplates()
            case .review: MatchReview()
            case .history: EditHistory()
            case .trash: TransactionTrash()
            case .files: FileCenter(rows: list)
            }
        }
        .onChange(of: search) { selected.removeAll() }
        .onChange(of: filter) { selected.removeAll() }
        .onChange(of: store.data["revision"]) { selected.removeAll() }
        .sheet(isPresented: $adding) { TransactionEditor(accountID: filter.account) }
        .sheet(isPresented: $filtering) { RegisterFilters(filter: $filter) }
        .sheet(item: $categorize) { QuickCategory(row: $0) }
        .sheet(isPresented: $batch) {
            BatchEdit(rows: list.filter { selected.contains($0.id) }) {
                selecting = false
                selected = []
            }
        }
        .confirmationDialog(
            "Move \(selected.count) transactions to trash?", isPresented: $deleting, titleVisibility: .visible
        ) {
            Button("Move to Trash", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "trashRows", "ids": .array(selected.map(JSON.string))])
                        selecting = false
                        selected = []
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("Includes both transfer sides and all payment contributions.")
        }
        .ledgerError($error)
    }
    private func canCategorize(_ row: JSON, refunded: Set<String>) -> Bool {
        store.canEdit && store.online && row.ledgerType == "expense" && row["amount"].int < 0
            && row["splits"].array.isEmpty && row["paymentId"].isNull && row["transferId"].isNull
            && row["occurrence"].isNull && !row["review"].bool && !refunded.contains(row.id)
    }
    @ToolbarContentBuilder private func commands(_ list: [JSON]) -> some ToolbarContent {
        ToolbarItemGroup(placement: .topBarTrailing) {
            if selecting {
                Menu {
                    Button("Select All") { selected = Set(list.map(\.id)) }.disabled(list.count > 5000)
                    Button("Deselect All") { selected.removeAll() }
                    Button("Edit Selected") { batch = true }.disabled(selected.isEmpty)
                    Button("Move to Trash", role: .destructive) { deleting = true }.disabled(selected.isEmpty)
                } label: {
                    Label("Selection Actions", systemImage: "ellipsis.circle")
                }
                Button("Done") {
                    selecting = false
                    selected = []
                }
            } else {
                Button {
                    filtering = true
                } label: {
                    Label(
                        "Filter",
                        systemImage: filter == RegisterFilter()
                            ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                }
                .accessibilityIdentifier("transactions.filter")
                Menu {
                    if store.online && store.canEdit {
                        Button("Select", systemImage: "checkmark.circle") { selecting = true }
                    }
                    Button("Transfer Matches", systemImage: "arrow.left.arrow.right") { tool = .transfers }
                        .accessibilityIdentifier("transactions.transferMatches")
                    Button("Spreadsheet", systemImage: "tablecells") { tool = .spreadsheet }
                    Button("Import & Export", systemImage: "square.and.arrow.up") { tool = .files }
                    Button("Templates", systemImage: "doc.on.doc") { tool = .templates }
                    Button("Pending & Duplicates", systemImage: "rectangle.on.rectangle") { tool = .review }
                    Button("Edit History", systemImage: "arrow.uturn.backward") { tool = .history }
                    Button("Trash", systemImage: "trash") { tool = .trash }
                } label: {
                    Label("Transaction Tools", systemImage: "ellipsis.circle")
                }
            }
        }
        if !selecting && store.canEdit {
            if #available(iOS 26, *) {
                ToolbarItem(placement: .primaryAction) {
                    addAction.buttonStyle(.glassProminent).buttonBorderShape(.circle).tint(Color.budgetAction)
                }
            } else {
                ToolbarItem(placement: .primaryAction) {
                    addAction.buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(Color.budgetAction)
                }
            }
        }
    }
    private var addAction: some View {
        Button { adding = true } label: {
            Label("Add Transaction", systemImage: "plus")
                .labelStyle(.iconOnly).font(.title3.weight(.semibold))
        }
        .disabled(store.busy)
    }
}

private struct RegisterFilters: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Binding var filter: RegisterFilter
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LedgerChooser(
                        title: "Account", selection: $filter.account,
                        choices: store.data["accounts"].array.map(\.ledgerOption), empty: "All")
                    LedgerChooser(
                        title: "Category", selection: $filter.category,
                        choices: [LedgerOption("uncategorized", "Uncategorized")]
                            + Ledger.categories(store.data["categories"].array, date: store.day), empty: "All")
                    Picker("Type", selection: $filter.type) {
                        Text("All").tag("")
                        ForEach(["expense", "income", "refund", "transfer"], id: \.self) {
                            Text($0.capitalized).tag($0)
                        }
                    }
                    Picker("Status", selection: $filter.status) {
                        Text("All").tag("")
                        ForEach(["Pending", "Posted", "Needs review", "Excluded"], id: \.self) { Text($0).tag($0) }
                    }
                    Picker("Currency", selection: $filter.currency) {
                        Text("All").tag("")
                        ForEach(Set(store.data["accounts"].array.map { $0["currency"].string }).sorted(), id: \.self) {
                            Text($0).tag($0)
                        }
                    }
                }
                Section {
                    dateField("From", $filter.start)
                    dateField("Through", $filter.end)
                    Picker("Sort by", selection: $filter.sort) {
                        ForEach(["Newest", "Oldest", "Payee", "Amount"], id: \.self) { Text($0).tag($0) }
                    }
                }
                Button("Reset Filters") { filter = RegisterFilter() }
            }
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .listSectionSpacing(16)
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
    @ViewBuilder private func dateField(_ label: String, _ value: Binding<String>) -> some View {
        Toggle(
            label,
            isOn: Binding(get: { !value.wrappedValue.isEmpty }, set: { value.wrappedValue = $0 ? store.today : "" }))
        if !value.wrappedValue.isEmpty {
            DatePicker(
                label,
                selection: Binding(get: { dayDate(value.wrappedValue) }, set: { value.wrappedValue = isoDay($0) }),
                displayedComponents: .date)
        }
    }
}

private struct QuickCategory: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    @State private var search = ""
    @State private var selected = ""
    private var options: [LedgerOption] {
        Ledger.categories(store.data["categories"].array, date: row["date"].string).filter {
            search.isEmpty || ($0.title + " " + $0.subtitle).localizedCaseInsensitiveContains(search)
        }
    }
    var body: some View {
        LedgerForm(
            title: "Change Category", disabled: selected.isEmpty || selected == row["categoryId"].string,
            action: {
                try await store.save(["kind": "categorize", "ids": [row["id"]], "categoryId": .string(selected)])
            }
        ) {
            Section { TransactionRow(entry: row) }
            Section {
                TextField("Search categories", text: $search)
                ForEach(options) { option in
                    Button {
                        selected = option.id
                    } label: {
                        HStack {
                            CategoryIcon(category: store.category(option.id), size: 30)
                            VStack(alignment: .leading) {
                                Text(option.title).foregroundStyle(.primary)
                                if !option.subtitle.isEmpty {
                                    Text(option.subtitle).font(.caption).foregroundStyle(Color.budgetMuted)
                                }
                            }
                            Spacer()
                            if selected == option.id { Image(systemName: "checkmark") }
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.accessibilityAddTraits(selected == option.id ? .isSelected : [])
                }
            }
        }
        .onAppear { selected = row["categoryId"].string }
    }
}
