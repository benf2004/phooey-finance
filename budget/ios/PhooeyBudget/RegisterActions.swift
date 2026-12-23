import SwiftUI

struct BatchEdit: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]
    let onSave: () -> Void
    @State private var category = ""
    @State private var payee = ""
    @State private var tags = ""
    @State private var group = ""
    @State private var clear = false
    @State private var visibility = ""
    private var canCategorize: Bool {
        rows.allSatisfy { $0["type"].string != "transfer" && $0["splits"].array.isEmpty && $0["refundOf"].isNull }
    }
    private var protectedRows: Bool { rows.contains { !$0["transferId"].isNull } }
    private var empty: Bool {
        !clear && [category, payee, tags, group, visibility].allSatisfy { $0.ledgerTrim.isEmpty }
    }
    var body: some View {
        LedgerForm(
            title: "Edit \(rows.count) Transactions", label: "Apply", disabled: empty || protectedRows || rows.isEmpty,
            action: save
        ) {
            if protectedRows {
                Text("Deselect linked transfers to edit the other transactions.")
            } else {
                Section {
                    LedgerChooser(
                        title: "Category", selection: $category,
                        choices: Ledger.categories(store.data["categories"].array, date: store.day), empty: "Unchanged"
                    )
                    .disabled(!canCategorize)
                    LedgerField("Payee", $payee, hint: "Unchanged")
                    LedgerField("Add tags", $tags, hint: "Separate with commas")
                    LedgerField("Group", $group, hint: "Unchanged").disabled(clear)
                    Toggle("Remove from Groups", isOn: $clear)
                    Picker("Budget", selection: $visibility) {
                        Text("Unchanged").tag("")
                        Text("Include").tag("include")
                        Text("Exclude").tag("exclude")
                    }
                } footer: {
                    if !canCategorize {
                        Text("Categories can’t change together for splits, linked refunds or transfers.")
                    }
                }
                Section("Selection") { ForEach(rows) { TransactionRow(entry: $0) } }
            }
        }
    }
    private func save() async throws {
        let updates = rows.map { source in
            var row = source
            if !category.isEmpty { row["categoryId"] = .string(category) }
            if !payee.ledgerTrim.isEmpty { row.ledgerSet("payee", payee) }
            if clear { row.remove("groupId") } else if !group.ledgerTrim.isEmpty { row.ledgerSet("groupId", group) }
            if !tags.ledgerTrim.isEmpty {
                row["tags"] = .array(Ledger.splitTags(row["tags"].ledgerText + "," + tags).map(JSON.string))
            }
            if !visibility.isEmpty { row["excluded"] = .bool(visibility == "exclude") }
            return row
        }
        try await store.save(["kind": "editRows", "label": "Bulk edit", "rows": .array(updates)])
        onSave()
    }
}

struct TransactionTemplates: View {
    @Environment(BudgetStore.self) private var store
    @State private var editing: JSON?
    @State private var remove: JSON?
    @State private var adding = false
    @State private var error: String?
    var body: some View {
        List {
            ForEach(store.data["templates"].array) { template in
                Section(template["name"].string) {
                    TransactionRow(entry: template["entry"])
                    if store.canEdit {
                        Button("Use Template") { editing = template["entry"] }
                        Button("Remove", role: .destructive) { remove = template }.disabled(!store.online)
                    }
                }
            }
        }
        .overlay {
            if store.data["templates"].array.isEmpty {
                ContentUnavailableView {
                    Label("No Templates", systemImage: "doc.on.doc")
                } description: {
                    if store.canEdit {
                        Text(
                            store.online
                                ? "Save a transaction as a template in More Details."
                                : "Templates require a connection.")
                    }
                } actions: {
                    if store.canEdit && store.online
                        && store.data["accounts"].array.contains(where: { !$0["archived"].bool })
                    {
                        Button("Add Transaction", systemImage: "plus") { adding = true }
                            .buttonStyle(.borderedProminent).controlSize(.large)
                    }
                }
            }
        }
        .navigationTitle("Templates")
        .sheet(isPresented: $adding) { TransactionEditor() }
        .sheet(item: $editing) { TransactionEditor(prefill: $0) }
        .confirmationDialog(
            "Remove this template?", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }),
            presenting: remove
        ) { t in
            Button("Remove", role: .destructive) {
                Task {
                    do { try await store.save(["kind": "removeTemplate", "id": .string(t.id)]) } catch {
                        self.error = error.localizedDescription
                    }
                }
            }
        }
        .ledgerError($error)
    }
}

struct TransactionTrash: View {
    @Environment(BudgetStore.self) private var store
    @State private var purge: JSON?
    @State private var error: String?
    var body: some View {
        List {
            ForEach(store.data["trash"].array.reversed()) { group in
                Section(dayLabel(String(group["date"].string.prefix(10)))) {
                    ForEach(group["rows"].array) { TransactionRow(entry: $0) }
                    if store.canEdit && store.online {
                        Button("Restore", systemImage: "arrow.uturn.backward") { save("restoreRows", group) }
                        Button("Delete Permanently", role: .destructive) { purge = group }
                    }
                }
            }
        }
        .overlay {
            if store.data["trash"].array.isEmpty { ContentUnavailableView("Trash Is Empty", systemImage: "trash") }
        }
        .navigationTitle("Trash")
        .confirmationDialog(
            "Delete permanently?", isPresented: Binding(get: { purge != nil }, set: { if !$0 { purge = nil } }),
            titleVisibility: .visible, presenting: purge
        ) { group in
            Button("Delete Permanently", role: .destructive) { save("purgeRows", group) }
        } message: { group in
            Text("This will permanently delete \(group["rows"].array.count) transactions. You can’t recover them.")
        }
        .ledgerError($error)
    }
    private func save(_ kind: String, _ group: JSON) {
        Task {
            do { try await store.save(["kind": .string(kind), "id": .string(group.id)]) } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct EditHistory: View {
    @Environment(BudgetStore.self) private var store
    @State private var error: String?
    var body: some View {
        List {
            ForEach(store.data["edits"].array.reversed()) { batch in
                let redo = batch["undone"].bool
                Section {
                    DisclosureGroup(batch["name"].string) {
                        ForEach(["before", "after"], id: \.self) { field in
                            Text(field.capitalized).font(.headline)
                            ForEach(batch[field].array) { TransactionRow(entry: $0) }
                        }
                    }
                    if store.online && store.canEdit {
                        Button(
                            redo ? "Redo" : "Undo", systemImage: redo ? "arrow.uturn.forward" : "arrow.uturn.backward"
                        ) {
                            Task {
                                do {
                                    try await store.save([
                                        "kind": redo ? "redoRows" : "undoRows", "id": .string(batch.id),
                                    ])
                                } catch { self.error = error.localizedDescription }
                            }
                        }.disabled(store.busy)
                    }
                }
            }
        }
        .overlay {
            if store.data["edits"].array.isEmpty {
                ContentUnavailableView {
                    Label("No Recent Changes", systemImage: "clock.arrow.circlepath")
                } description: {
                    Text("History includes bulk edits, spreadsheet changes and rules.")
                } actions: {
                    NavigationLink {
                        TransferMatchesScreen()
                    } label: {
                        Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                    }
                }
            }
        }
        .navigationTitle("Edit History")
        .ledgerError($error)
    }
}

struct LedgerMatch: Identifiable {
    let first: JSON
    let second: JSON
    var id: String { first.id + ":" + second.id }
    var action: JSON {
        return ["kind": "mergeDuplicate", "keep": .string(first.id), "remove": .string(second.id)]
    }
    static func eligible(_ rows: [JSON]) -> [JSON] {
        let refunded = Set(rows.compactMap { $0["refundOf"].isNull ? nil : $0["refundOf"].string })
        return rows.filter {
            $0["paymentId"].isNull && $0["transferId"].isNull && $0["refundOf"].isNull && !refunded.contains($0.id)
        }
        .sorted { $0["date"].string > $1["date"].string }
    }
    // Transfers use the household engine. The seven-day window here applies only to duplicates.
    static func duplicates(_ rows: [JSON]) -> [LedgerMatch] {
        let eligible = eligible(rows)
        var groups = [Int: [JSON]]()
        var pairs = [LedgerMatch]()
        var limit = ""
        var day = ""
        for row in eligible {
            if day != row["date"].string {
                day = row["date"].string
                limit = shifted(day, by: 7)
            }
            let amount = row["amount"].int
            for other in (groups[amount] ?? []).reversed() {
                if other["date"].string > limit { break }
                guard !other["dismissed"].array.contains(row["id"]), !row["dismissed"].array.contains(other["id"]),
                    row["accountId"] == other["accountId"], row["type"] == other["type"],
                    row["providerId"].isNull || other["providerId"].isNull,
                    row["review"].bool || other["review"].bool
                        || row["payee"].string.lowercased() == other["payee"].string.lowercased()
                else { continue }
                let swap = !row["providerId"].isNull || !row["occurrence"].isNull
                pairs.append(LedgerMatch(first: swap ? row : other, second: swap ? other : row))
                if pairs.count == 100 { return pairs }
            }
            groups[amount, default: []].append(row)
        }
        return pairs
    }
}

struct MatchReview: View {
    @Environment(BudgetStore.self) private var store
    @State private var wide = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var pending: JSON?
    @State private var review: LedgerMatch?
    @State private var error: String?
    @State private var candidates = [LedgerMatch]()
    private var rows: [JSON] { store.data["transactions"].array }
    private var pendingRows: [JSON] { rows.filter { $0["pending"].bool && $0["transferId"].isNull } }
    private var editable: Bool { store.canEdit && store.online }
    var body: some View {
        List {
            Section {
                NavigationLink {
                    TransferMatchesScreen()
                } label: {
                    Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                }
            }
            if !pendingRows.isEmpty {
                Section("Pending") {
                    ForEach(pendingRows) { row in
                        NavigationLink {
                            TransactionDetail(entry: row)
                        } label: {
                            TransactionRow(entry: row)
                        }
                        if editable { Button("Mark as Posted") { pending = row } }
                    }
                }
            }
            ForEach(candidates) { pair in
                Section {
                    if wide {
                        HStack(spacing: 16) {
                            TransactionRow(entry: pair.first)
                            Divider()
                            TransactionRow(entry: pair.second)
                        }
                    } else {
                        TransactionRow(entry: pair.first)
                        TransactionRow(entry: pair.second)
                    }
                    if editable {
                        MatchActions(title: "Possible duplicate") {
                            Button("Dismiss") {
                                save(["kind": "dismissMatch", "left": pair.first["id"], "right": pair.second["id"]])
                            }.buttonStyle(.bordered)
                            Button("Review") { review = pair }.buttonStyle(.borderedProminent)
                        }
                        .controlSize(.large)
                        .disabled(store.busy)
                    }
                } header: {
                    if !editable { Text("Possible duplicate") }
                }
            }
            if candidates.isEmpty && pendingRows.isEmpty {
                ContentUnavailableView("Nothing to Review", systemImage: "checkmark.circle")
            }
        }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .listSectionSpacing(16)
        .navigationTitle("Pending & Duplicates")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.data["revision"]) {
            candidates = LedgerMatch.duplicates(rows)
        }
        .confirmationDialog(
            "Post this transaction?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible, presenting: pending
        ) { row in
            Button("Mark as Posted") { save(["kind": "resolvePending", "id": row["id"]]) }
        } message: { row in
            Text("Include \(row["payee"].string) in your balance and spending.")
        }
        .sheet(item: $review) { pair in
            LedgerForm(title: "Merge Duplicates", label: "Merge", action: { try await store.save(pair.action) }) {
                Section("Keep") { TransactionRow(entry: pair.first) }
                Section {
                    TransactionRow(entry: pair.second)
                } header: {
                    Text("Merge and remove")
                } footer: {
                    Text("Notes, tags and categories are merged into the kept transaction where possible.")
                }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .ledgerError($error)
    }
    private func save(_ action: JSON) {
        Task {
            do { try await store.save(action) } catch { self.error = error.localizedDescription }
        }
    }
}
