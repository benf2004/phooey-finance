import SwiftUI

enum LedgerColumn: String, CaseIterable, Identifiable {
    case date, categoryId, amount, baseAmount, accountId, payee, note, tags, type, groupId, method, location, reference,
        time, url, pending, excluded
    var id: String { rawValue }
    var title: String {
        switch self {
        case .categoryId: return "Category"
        case .accountId: return "Account"
        case .groupId: return "Group"
        case .url: return "Link"
        case .pending: return "Status"
        case .excluded: return "Budget"
        case .baseAmount: return "Base amount"
        default: return rawValue.capitalized
        }
    }
    var number: Bool { self == .amount || self == .baseAmount }
    var width: CGFloat {
        switch self {
        case .payee, .accountId, .note, .categoryId, .url: return 178
        case .date, .time, .pending, .type: return 124
        default: return 150
        }
    }
    var choices: [String] {
        switch self {
        case .type: return ["Expense", "Income", "Refund"]
        case .pending: return ["Posted", "Pending"]
        case .excluded: return ["Include", "Exclude"]
        default: return []
        }
    }
    func protected(_ row: JSON) -> Bool {
        if self == .baseAmount || !row["transferId"].isNull { return true }
        if row["type"].string == "transfer" && [.type, .categoryId].contains(self) { return true }
        if row.bankEntry && [.accountId, .date, .amount, .pending].contains(self) { return true }
        if (!row["paymentId"].isNull || !row["refundOf"].isNull || !row["splits"].array.isEmpty)
            && [.type, .amount, .accountId, .categoryId].contains(self)
        {
            return true
        }
        return !row["paymentId"].isNull && [.date, .pending].contains(self)
    }
    static let standard = Array(allCases.prefix(8))
    static func clipboardCell(_ value: String) -> String {
        let plain = value.replacingOccurrences(of: "[\r\n\t]", with: " ", options: .regularExpression)
        if let c = plain.ledgerTrim.first, "=+@-".contains(c),
            plain.range(of: #"^[-+]?[0-9]+(?:\.[0-9]+)?$"#, options: .regularExpression) == nil
        {
            return "'" + plain
        }
        return plain
    }
}

private struct SheetCell: Identifiable, Equatable {
    let row: Int
    let column: Int
    var id: String { "\(row).\(column)" }
}

struct LedgerSpreadsheet: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    let accountID: String
    @State private var columns = LedgerColumn.standard
    @State private var sort: LedgerColumn?
    @State private var descending = false
    @State private var sorted = [JSON]()
    @State private var offset = 0
    @State private var cells = [JSON]()
    @State private var editing: SheetCell?
    @State private var paste: SheetCell?
    @State private var selected: SheetCell?
    @State private var endpoint: SheetCell?
    @State private var range = false
    @State private var customizing = false
    @State private var entering = false
    @State private var error: String?
    @State private var loaded = false
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    private let pageSize = 60
    private var writable: Bool { store.canEdit && store.online }
    private var page: [JSON] { Array(sorted.dropFirst(offset).prefix(pageSize)) }
    private var revisions: [String] {
        [
            store.household.id, String(store.data["revision"].int), sort?.rawValue ?? "", descending.description,
            columns.map(\.rawValue).joined(separator: ","), String(offset),
        ]
    }
    private var columnsKey: String { preferenceKey(store, "spreadsheet.columns") }

    var body: some View {
        VStack(spacing: 0) {
            controls
            Divider()
            if sorted.isEmpty && loaded {
                ContentUnavailableView(
                    "No Rows", systemImage: "tablecells", description: Text("Add a transaction or paste rows to begin.")
                )
            } else {
                ScrollView([.horizontal, .vertical]) {
                    LazyVStack(alignment: .leading, spacing: 0, pinnedViews: .sectionHeaders) {
                        Section {
                            ForEach(Array(page.enumerated()), id: \.element.id) { index, row in
                                rowView(row, index)
                                Divider()
                            }
                        } header: {
                            header
                        }
                    }
                }
                .id(offset)
            }
            Divider()
            paging
        }
        .navigationTitle("Spreadsheet")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Choose Columns", systemImage: "rectangle.split.3x1") { customizing = true }
                if writable { Button("New Row", systemImage: "plus") { entering = true } }
            }
        }
        .onAppear {
            if !loaded, let saved = UserDefaults.standard.stringArray(forKey: columnsKey) {
                let valid = saved.compactMap(LedgerColumn.init(rawValue:))
                if !valid.isEmpty && Set(valid).count == valid.count { columns = valid }
            }
        }
        .task(id: revisions) { reload() }
        .sheet(isPresented: $customizing) {
            ColumnChoices(current: columns) { next in
                columns = next
                if let sort, !next.contains(sort) { self.sort = nil }
                UserDefaults.standard.set(next.map(\.rawValue), forKey: columnsKey)
            }
        }
        .sheet(isPresented: $entering) { TransactionEditor(accountID: accountID) }
        .sheet(item: $editing) { slot in
            if page.indices.contains(slot.row) && columns.indices.contains(slot.column) {
                CellEditor(row: page[slot.row], column: columns[slot.column], text: cellText(slot))
            }
        }
        .sheet(item: $paste) { slot in
            PasteReview(
                rows: Array(sorted.dropFirst(offset + slot.row).prefix(5000)),
                columns: Array(columns.dropFirst(slot.column)), rowNumber: offset + slot.row + 1,
                accountID: accountID, revision: store.data["revision"])
        }
        .ledgerError($error)
    }

    private var controls: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 18) {
                if let selected {
                    Text(
                        "\(columns.indices.contains(selected.column) ? columns[selected.column].title : "") · \(offset + selected.row + 1)"
                    )
                    .font(.subheadline).foregroundStyle(.secondary)
                }
                Button(range ? "End Range" : "Select Range", systemImage: "rectangle.dashed") {
                    range.toggle()
                    if !range { endpoint = nil }
                }.disabled(page.isEmpty)
                Button("Copy", systemImage: "doc.on.doc") { copyCells() }.disabled(selected == nil)
                    .keyboardShortcut("c")
                if writable {
                    if let selected {
                        Button("Paste Here", systemImage: "doc.on.clipboard") { paste = selected }
                    }
                    Button("Append Rows", systemImage: "text.append") {
                        paste = SheetCell(row: sorted.count - offset, column: 0)
                    }
                }
                NavigationLink {
                    EditHistory()
                } label: {
                    Label("Edit History", systemImage: "clock.arrow.circlepath")
                }
            }.padding(.horizontal).frame(minHeight: 52)
        }
    }

    private var header: some View {
        HStack(spacing: 0) {
            Text("#").frame(width: 54 * scale)
            ForEach(columns) { key in
                Button {
                    if sort == key {
                        descending.toggle()
                    } else {
                        sort = key
                        descending = key == .date
                    }
                    offset = 0
                } label: {
                    HStack {
                        Text(key.title)
                        if sort == key { Image(systemName: descending ? "arrow.down" : "arrow.up") }
                    }.padding(.horizontal, 8).frame(
                        width: key.width * scale, alignment: key.number ? .trailing : .leading)
                }
            }
        }.font(.subheadline.weight(.semibold)).frame(minHeight: 48 * scale).background(
            Color(uiColor: .secondarySystemBackground))
    }
    private func rowView(_ row: JSON, _ index: Int) -> some View {
        HStack(spacing: 0) {
            NavigationLink {
                TransactionDetail(entry: row)
            } label: {
                Text("\(offset + index + 1)").font(.footnote).monospacedDigit().frame(
                    width: 54 * scale, height: 48 * scale)
            }.accessibilityLabel("Open \(row["payee"].string)")
            ForEach(Array(columns.enumerated()), id: \.element.id) { col, key in
                let slot = SheetCell(row: index, column: col)
                let text = cellText(slot)
                let readOnly = !writable || key.protected(row)
                Button {
                    if range && selected != nil {
                        endpoint = slot
                    } else {
                        selected = slot
                        endpoint = nil
                    }
                    if !range && !readOnly { editing = slot }
                } label: {
                    Text(text.isEmpty ? "—" : text)
                        .lineLimit(1)
                        .monospacedDigit()
                        .foregroundStyle(readOnly || text.isEmpty ? Color.secondary : Color.primary)
                        .padding(.horizontal, 8)
                        .frame(
                            width: key.width * scale, height: 48 * scale, alignment: key.number ? .trailing : .leading
                        )
                        .background(highlighted(slot) ? Color.accentColor.opacity(0.14) : .clear)
                        .overlay(alignment: .leading) { Divider() }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(offset + index + 1), \(key.title), \(text)")
                .accessibilityHint(readOnly ? "Read only" : "Edit cell")
                .accessibilityAddTraits(highlighted(slot) ? .isSelected : [])
                .contextMenu {
                    Button("Copy Cell", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = LedgerColumn.clipboardCell(text)
                    }
                    if writable { Button("Paste Here", systemImage: "doc.on.clipboard") { paste = slot } }
                }
            }
        }
    }

    private var paging: some View {
        HStack {
            Button("Previous", systemImage: "chevron.left") { offset = max(0, offset - pageSize) }
                .disabled(offset == 0)
            Spacer()
            Text(sorted.isEmpty ? "0 rows" : "\(offset + 1)–\(min(offset + pageSize, sorted.count)) of \(sorted.count)")
                .font(.caption).monospacedDigit()
            Spacer()
            Button("Next", systemImage: "chevron.right") { offset += pageSize }
                .disabled(offset + pageSize >= sorted.count)
        }.padding(.horizontal).frame(minHeight: 52)
    }
    private func reload() {
        selected = nil
        endpoint = nil
        do {
            if let sort {
                let values = try store.evaluate("sheetCells", [store.data, .array(rows), [.string(sort.rawValue)]])
                    .array
                let pairs = zip(rows, values).sorted { lhs, rhs in
                    let l = lhs.1[0].string
                    let r = rhs.1[0].string
                    if sort.number {
                        let a = Decimal(string: l, locale: Locale(identifier: "en_US_POSIX")) ?? .zero
                        let b = Decimal(string: r, locale: Locale(identifier: "en_US_POSIX")) ?? .zero
                        return descending ? a > b : a < b
                    }
                    return l.localizedStandardCompare(r) == (descending ? .orderedDescending : .orderedAscending)
                }
                sorted = pairs.map(\.0)
            } else {
                sorted = rows
            }
            if offset >= sorted.count { offset = 0 }
            cells = try store.evaluate(
                "sheetCells", [store.data, .array(page), .array(columns.map { .string($0.rawValue) })]
            ).array
            loaded = true
        } catch { self.error = error.localizedDescription }
    }
    private func cellText(_ slot: SheetCell) -> String {
        guard cells.indices.contains(slot.row) else { return "" }
        return cells[slot.row][slot.column].string
    }
    private func highlighted(_ cell: SheetCell) -> Bool {
        guard let start = selected else { return false }
        let end = endpoint ?? start
        return (min(start.row, end.row)...max(start.row, end.row)).contains(cell.row)
            && (min(start.column, end.column)...max(start.column, end.column)).contains(cell.column)
    }
    private func copyCells() {
        guard let start = selected else { return }
        let end = endpoint ?? start
        var lines = [String]()
        for i in min(start.row, end.row)...max(start.row, end.row) {
            let range = min(start.column, end.column)...max(start.column, end.column)
            let values = range.map { LedgerColumn.clipboardCell(cellText(SheetCell(row: i, column: $0))) }
            lines.append(values.joined(separator: "\t"))
        }
        UIPasteboard.general.string = lines.joined(separator: "\n")
    }
}

private struct ColumnChoices: View {
    @Environment(\.dismiss) private var dismiss
    @State private var selection: [LedgerColumn]
    let apply: ([LedgerColumn]) -> Void
    init(current: [LedgerColumn], apply: @escaping ([LedgerColumn]) -> Void) {
        _selection = State(initialValue: current)
        self.apply = apply
    }
    var body: some View {
        NavigationStack {
            List {
                Section("Visible") {
                    ForEach(selection) { key in Text(key.title) }
                        .onDelete { indexes in
                            if indexes.count < selection.count { selection.remove(atOffsets: indexes) }
                        }
                        .onMove { selection.move(fromOffsets: $0, toOffset: $1) }
                }
                Section("Available") {
                    ForEach(LedgerColumn.allCases.filter { !selection.contains($0) }) { key in
                        Button(key.title, systemImage: "plus.circle") { selection.append(key) }
                    }
                }
                Button("Restore Default Columns") { selection = LedgerColumn.standard }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Columns").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        apply(selection)
                        dismiss()
                    }
                }
            }
        }
    }
}

private struct CellEditor: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    let column: LedgerColumn
    @State private var value: String
    init(row: JSON, column: LedgerColumn, text: String) {
        self.row = row
        self.column = column
        _value = State(initialValue: text)
    }
    var body: some View {
        LedgerForm(
            title: column.title,
            action: {
                guard store.data["transactions"].array.first(where: { $0.id == row.id }) == row else {
                    throw BudgetFailure("This transaction changed. Open the latest row and try again.")
                }
                let patch = JSON.object([column.rawValue: .string(value)])
                let updated = try store.evaluate("rowFromDraft", [store.data, row, patch, .string(store.today)])
                try await store.save(["kind": "editRows", "label": .string("Edit " + column.title), "rows": [updated]])
            }
        ) {
            Section {
                TransactionRow(entry: row)
                if column == .date {
                    DatePicker(
                        "Date", selection: Binding(get: { dayDate(value) }, set: { value = isoDay($0) }),
                        displayedComponents: .date)
                } else if column == .categoryId {
                    let options = Ledger.categories(store.data["categories"].array, date: row["date"].string)
                    Picker("Category", selection: $value) {
                        Text("Uncategorized").tag("")
                        ForEach(options) { choice in
                            let path = choice.subtitle.isEmpty ? choice.title : choice.subtitle + " › " + choice.title
                            Text(path).tag(path)
                        }
                    }
                } else if column == .accountId {
                    Picker("Account", selection: $value) {
                        ForEach(store.data["accounts"].array.filter { !$0["archived"].bool }) { account in
                            Text(account["name"].string).tag(account["name"].string)
                        }
                    }
                } else if !column.choices.isEmpty {
                    Picker(column.title, selection: $value) {
                        ForEach(column.choices, id: \.self) { Text($0).tag($0) }
                    }
                } else {
                    TextField(column.title, text: $value, axis: .vertical)
                        .keyboardType(column.number ? .numbersAndPunctuation : .default)
                        .autocorrectionDisabled()
                }
            } footer: {
                if column.number { Text("Use a period as the decimal separator. For a refund, use a plus sign.") }
            }
        }.presentationDetents([.medium, .large])
    }
}

private struct PasteReview: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    let columns: [LedgerColumn]
    let rowNumber: Int
    let accountID: String
    let revision: JSON
    @State private var text = ""
    @State private var preview = [JSON]()
    @State private var skip = false
    @State private var issue: String?
    private var valid: [JSON] { preview.compactMap { $0["value"].isNull ? nil : $0["value"] } }
    private var invalid: Int { preview.count - valid.count }
    private var stale: Bool { revision != store.data["revision"] }
    var body: some View {
        LedgerForm(
            title: "Review Paste", label: "Apply", disabled: valid.isEmpty || (invalid > 0 && !skip) || stale,
            action: {
                try await store.save(["kind": "editRows", "label": "Paste", "rows": .array(valid)])
            }
        ) {
            Section {
                TextField("Paste tab-separated rows", text: $text, axis: .vertical)
                    .lineLimit(4...8).textInputAutocapitalization(.never).autocorrectionDisabled()
                PasteButton(payloadType: String.self) { strings in text = strings.joined(separator: "\n") }
                Button("Preview Rows") { calculate() }.disabled(text.isEmpty || stale)
            } header: {
                Text("Start at row \(rowNumber)")
            } footer: {
                Text(columns.map(\.title).joined(separator: " · "))
                Text("Use YYYY-MM-DD for dates and a period for decimals. Leave Base amount blank.")
            }
            if stale { Text("The ledger changed. Close this sheet and select a new destination.") }
            if let issue { Text(issue) }
            if !preview.isEmpty && !stale {
                Section("\(valid.count) valid rows") {
                    if invalid > 0 { Toggle("Skip \(invalid) invalid rows and keep positions", isOn: $skip) }
                    ForEach(Array(preview.enumerated()), id: \.offset) { index, item in
                        VStack(alignment: .leading, spacing: 5) {
                            let label =
                                item["original"].isNull
                                ? "New transaction" : "Update " + item["original"]["payee"].string
                            Text("\(rowNumber + index) · \(label)").font(.caption).foregroundStyle(.secondary)
                            if item["value"].isNull {
                                Label(item["error"].string, systemImage: "exclamationmark.triangle")
                            } else {
                                TransactionRow(entry: item["value"])
                            }
                        }
                    }
                }
            }
        }
        .onChange(of: text) {
            preview = []
            issue = nil
            skip = false
        }
    }
    private func calculate() {
        guard text.utf8.count <= 1_500_000 else {
            issue = "Use a smaller range or import the file instead."
            return
        }
        var normalized = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        if normalized.hasSuffix("\n") { normalized.removeLast() }
        let input = normalized.components(separatedBy: "\n")
        guard input.count <= 5000 else {
            issue = "Paste up to 5,000 rows at a time."
            return
        }
        let matrix: [JSON] = input.map { .array($0.components(separatedBy: "\t").map(JSON.string)) }
        do {
            preview = try store.evaluate(
                "previewPaste",
                [
                    store.data, .array(Array(rows.prefix(input.count))),
                    .array(columns.map { .string($0.rawValue) }), .array(matrix), .string(store.today),
                    .string(accountID),
                ]
            ).array
        } catch { issue = error.localizedDescription }
    }
}
