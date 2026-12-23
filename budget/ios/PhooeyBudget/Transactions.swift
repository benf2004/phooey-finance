import SwiftUI

struct TransactionRow: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.budgetPreferenceRevision) private var preferences
    let entry: JSON
    var visibleAmount: Int? = nil
    var showDate = true
    private var metadata: String {
        let category =
            entry["splits"].array.isEmpty ? store.category(entry["categoryId"].string)["name"].string : "Split"
        let name = store.account(entry["accountId"].string)["name"].string
        return [category, name, showDate ? dayLabel(entry["date"].string) : ""].filter { !$0.isEmpty }.joined(
            separator: " · ")
    }
    private var status: String {
        [
            entry["transferOrigin"]["automatic"].bool ? "Linked automatically" : "",
            entry["pending"].bool ? "Pending" : "", entry["review"].bool ? "Needs review" : "",
            entry["excluded"].bool ? "Excluded" : "", entry.ledgerType == "refund" ? "Refund" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var body: some View {
        let unit = store.account(entry["accountId"].string)["currency"].string
        let amount = visibleAmount ?? entry["amount"].int
        let _ = preferences
        let compact = preferenceValue(store, "density") == "compact"
        let transfer = entry["type"].string == "transfer"
        HStack(spacing: 11) {
            if !textSize.isAccessibilitySize {
                if transfer {
                    LedgerSymbol(icon: "arrow.left.arrow.right", color: .secondary)
                } else if !entry["splits"].array.isEmpty {
                    LedgerSymbol(icon: "arrow.triangle.branch", color: .indigo)
                } else if entry["categoryId"].string.isEmpty {
                    LedgerSymbol(icon: "tag", color: .secondary)
                } else {
                    CategoryIcon(category: store.category(entry["categoryId"].string), size: compact ? 30 : 36)
                }
            }
            let layout =
                textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(alignment: .top))
            layout {
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry["payee"].string).font(.body.weight(.medium)).lineLimit(
                        textSize.isAccessibilitySize ? nil : 2)
                    Text(metadata).font(.caption).foregroundStyle(Color("SupportingText"))
                    if !status.isEmpty {
                        Text(status).font(.caption.weight(.medium)).foregroundStyle(Color("SupportingText"))
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
                Text((amount > 0 ? "+" : "") + store.money(amount, unit.isEmpty ? store.currency : unit))
                    .font(.body.weight(.medium)).monospacedDigit()
                    .foregroundStyle(!transfer && amount > 0 ? Color.accentColor : Color.primary)
                    .layoutPriority(1)
            }
        }
        .padding(.vertical, compact ? 0 : 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct TransactionDetail: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let entry: JSON
    @State private var editing = false
    @State private var duplicate = false
    @State private var trash = false
    @State private var posting = false
    @State private var error: String?
    @State private var base: JSON = .null
    private var rows: [JSON] { store.data["transactions"].array }
    private var row: JSON { rows.first(where: { $0.id == entry.id }) ?? entry }
    private var unit: String { store.account(row["accountId"].string)["currency"].string }
    private var related: [JSON] {
        rows.filter { t in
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
            row["transferOrigin"]["automatic"].bool ? "Linked automatically" : "",
            row["pending"].bool ? "Pending" : "", row["review"].bool ? "Needs review" : "",
            row["excluded"].bool ? "Excluded" : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        return VStack(spacing: 6) {
            Text(row["payee"].string).font(.headline)
            Text((amount > 0 ? "+" : "") + store.money(amount, unit.isEmpty ? store.currency : unit))
                .font(.system(.largeTitle, design: .rounded, weight: .semibold)).monospacedDigit()
                .foregroundStyle(amount > 0 && row["type"].string != "transfer" ? Color.accentColor : Color.primary)
                .minimumScaleFactor(0.75)
            Text("\(row.ledgerType.capitalized) · \(dayLabel(row["date"].string))")
                .font(.subheadline).foregroundStyle(Color("SupportingText"))
            if !status.isEmpty {
                Text(status).font(.subheadline.weight(.medium))
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }
    var body: some View {
        List {
            Section {
                summary
                LabeledContent("Account", value: store.account(row["accountId"].string)["name"].string)
                if row["splits"].array.isEmpty && row["type"].string != "transfer" {
                    let name = store.category(row["categoryId"].string)["name"].string
                    LabeledContent("Category", value: name.isEmpty ? "Uncategorized" : name)
                }
                if unit != store.currency {
                    LabeledContent("Base amount", value: base.isNull ? "Rate unavailable" : store.money(base.int))
                }
                if !row["originalAmount"].isNull {
                    LabeledContent(
                        "Original amount", value: store.money(row["originalAmount"].int, row["originalCurrency"].string)
                    )
                }
                if !row["tags"].array.isEmpty { LabeledContent("Tags", value: row["tags"].ledgerText) }
                if !row["note"].string.isEmpty { Text(row["note"].string).textSelection(.enabled) }
            }
            if !row["splits"].array.isEmpty {
                Section("Splits") {
                    ForEach(Array(row["splits"].array.enumerated()), id: \.offset) { _, part in
                        VStack(alignment: .leading, spacing: 4) {
                            LabeledContent(
                                store.category(part["categoryId"].string)["name"].string,
                                value: store.money(part["amount"].int, unit))
                            if !part["note"].string.isEmpty { Text(part["note"].string).font(.subheadline) }
                            if !part["tags"].array.isEmpty {
                                Text(part["tags"].ledgerText).font(.caption).foregroundStyle(Color("SupportingText"))
                            }
                        }
                    }
                }
            }
            if rows.contains(where: { $0.id == entry.id }) {
                TransferSections(entry: row)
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
                        LabeledContent(labels[key] ?? key.capitalized, value: value).textSelection(.enabled)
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
        .navigationTitle("Transaction")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canChange && row["transferId"].isNull {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit") { editing = true }
                        .accessibilityLabel("Edit Transaction").disabled(store.busy)
                }
            }
        }
        .task(id: row) {
            if unit != store.currency { base = (try? store.evaluate("baseValue", [store.data, row])) ?? .null }
        }
        .sheet(isPresented: $editing) { TransactionEditor(entry: row) }
        .sheet(isPresented: $duplicate) { TransactionEditor(prefill: row) }
        .confirmationDialog("Move this transaction to the trash?", isPresented: $trash, titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) {
                save(["kind": "trashRows", "ids": [.string(row.id)]], close: true)
            }
        } message: {
            if !row["transferId"].isNull {
                Text("Both sides of this transfer move to the trash.")
            } else if !row["paymentId"].isNull {
                Text("All contributions to this purchase move to the trash.")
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

private struct RegisterFilter: Equatable {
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

private enum RegisterTool: Hashable {
    case spreadsheet, templates, review, history, trash, files
}

struct TransactionRegister: View {
    @Environment(BudgetStore.self) private var store
    @State private var filter: RegisterFilter
    @State private var search = ""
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
    var body: some View {
        let list = rows
        let linked = refunded
        List {
            if !selecting && search.isEmpty {
                Section {
                    NavigationLink {
                        TransferMatchesScreen()
                    } label: {
                        Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                    }
                    .accessibilityIdentifier("transactions.transferMatches")
                }
            }
            if list.isEmpty {
                ContentUnavailableView(
                    "No Transactions", systemImage: "list.bullet.rectangle",
                    description: Text(
                        filter == RegisterFilter() && search.isEmpty
                            ? "Your purchases will appear here." : "Try another search or change your filters."))
                if filter != RegisterFilter() || !search.isEmpty {
                    Button("Clear Filters") {
                        filter = RegisterFilter()
                        search = ""
                    }
                }
            }
            Section {
                ForEach(list) { row in
                    if selecting {
                        Button {
                            if !selected.insert(row.id).inserted { selected.remove(row.id) }
                        } label: {
                            HStack {
                                Image(systemName: selected.contains(row.id) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(Color.accentColor)
                                TransactionRow(entry: row, visibleAmount: filter.amount(row))
                            }
                        }.buttonStyle(.plain).accessibilityAddTraits(selected.contains(row.id) ? .isSelected : [])
                    } else {
                        NavigationLink {
                            TransactionDetail(entry: row)
                        } label: {
                            TransactionRow(entry: row, visibleAmount: filter.amount(row))
                        }
                        .swipeActions(edge: .leading, allowsFullSwipe: false) {
                            if canCategorize(row, refunded: linked) {
                                Button("Category", systemImage: "tag.fill") { categorize = row }.tint(.indigo)
                            }
                        }
                    }
                }
            } header: {
                if !list.isEmpty { Text(selecting ? "\(selected.count) selected" : "\(list.count) transactions") }
            }
        }
        .navigationTitle("Transactions")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Payee, category, note or tag")
        .toolbar { commands(list) }
        .navigationDestination(item: $tool) { item in
            switch item {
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
            Text("Transfer pairs and all accounts paying for a purchase move together.")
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
                Menu {
                    if store.online && store.canEdit {
                        Button("Select", systemImage: "checkmark.circle") { selecting = true }
                    }
                    Button("Spreadsheet", systemImage: "tablecells") { tool = .spreadsheet }
                    Button("Import & Export", systemImage: "square.and.arrow.up") { tool = .files }
                    Button("Templates", systemImage: "doc.on.doc") { tool = .templates }
                    Button("Pending & Duplicates", systemImage: "rectangle.on.rectangle") { tool = .review }
                    Button("Edit History", systemImage: "arrow.uturn.backward") { tool = .history }
                    Button("Trash", systemImage: "trash") { tool = .trash }
                } label: {
                    Label("Transaction Tools", systemImage: "ellipsis.circle")
                }
                if store.canEdit { Button("Add Transaction", systemImage: "plus") { adding = true } }
            }
        }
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
                                    Text(option.subtitle).font(.caption).foregroundStyle(Color("SupportingText"))
                                }
                            }
                            Spacer()
                            if selected == option.id { Image(systemName: "checkmark") }
                        }.frame(minHeight: 40).contentShape(Rectangle())
                    }.accessibilityAddTraits(selected == option.id ? .isSelected : [])
                }
            }
        }
        .onAppear { selected = row["categoryId"].string }
    }
}
