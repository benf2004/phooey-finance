import SwiftUI

/// A match belongs to a single version of a household. Never edit or remove
/// the saved legs to preview a match. The entire change is a single request.
struct TransferRequest: Identifiable {
    let id = UUID()
    let revision: JSON
    var source: JSON? = nil
    var previous: JSON? = nil
    var newSource = false

    var arguments: [JSON] {
        [source ?? .null, .string(previous?.id ?? ""), .bool(newSource)]
    }

    func commands(for other: JSON, data: JSON) throws -> JSON {
        guard revision == data["revision"], let source, !source.id.isEmpty, !other.id.isEmpty,
            source.id != other.id, other.id != previous?.id,
            source["accountId"] != other["accountId"],
            source["amount"].int.signum() * other["amount"].int.signum() == -1
        else { throw BudgetFailure("Transactions changed. Choose the match again.") }
        let rows = data["transactions"].array
        guard rows.contains(other), other["transferId"].string.isEmpty else {
            throw BudgetFailure("This match is no longer available.")
        }
        let link: JSON = ["kind": "linkTransfer", "left": source["id"], "right": other["id"]]
        if newSource {
            guard previous == nil, source["amount"].int < 0, source["type"] == "transfer",
                !rows.contains(where: { $0.id == source.id }),
                let to = data["accounts"].array.first(where: { $0.id == other["accountId"].string })
            else {
                throw BudgetFailure("Check the transfer accounts.")
            }
            var value = source
            value["payee"] = .string("To " + to["name"].string)
            return .array([["kind": "transaction", "value": value], link])
        }
        guard rows.contains(source) else { throw BudgetFailure("Reopen this transaction.") }
        if let previous {
            guard rows.contains(previous), !source["transferId"].string.isEmpty,
                previous["transferId"] == source["transferId"]
            else { throw BudgetFailure("This match changed.") }
            let unlink: JSON = ["kind": "unlinkTransfer", "left": source["id"], "right": previous["id"]]
            return .array([unlink, link])
        }
        guard source["transferId"].string.isEmpty else { throw BudgetFailure("Already linked.") }
        return link
    }
}

extension BudgetStore {
    func link(_ request: TransferRequest, to other: JSON) async throws {
        guard canEdit, online, !busy else { throw BudgetFailure("Reconnect to link transactions.") }
        let command = try request.commands(for: other, data: data)
        guard try evaluate("transferOptions", [data] + request.arguments).array.contains(other["id"]) else {
            throw BudgetFailure("Choose another transaction.")
        }
        try await save(command)
    }
}

struct TransferPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    let request: TransferRequest
    var choose: ((JSON) -> Void)? = nil
    @State private var anchor: JSON?
    @State private var search = ""
    @State private var account = ""
    @State private var candidates: [JSON] = []
    @State private var searchIndex: [String: String] = [:]
    @State private var failure: String?
    @State private var saveFailure: String?
    @State private var confirmation: JSON?
    @State private var saving = false
    @State private var loading = true

    private var current: TransferRequest {
        var value = request
        if let anchor { value.source = anchor }
        return value
    }
    private var first: JSON? { current.source }
    private var stale: Bool { request.revision != store.data["revision"] }
    @State private var accounts: [JSON] = []
    private var showUnits: Bool {
        var codes = Set(accounts.map { $0["currency"].string })
        if let first { codes.insert(store.account(first["accountId"].string)["currency"].string) }
        return codes.count > 1
    }
    private var title: String {
        if request.previous != nil { return "Change Match" }
        if first == nil { return "Choose Transaction" }
        return "Link the Other Side"
    }

    private var visible: [JSON] {
        let query = search.ledgerTrim
        if query.isEmpty && account.isEmpty { return candidates }
        return candidates.filter { row in
            guard account.isEmpty || row["accountId"].string == account else { return false }
            if query.isEmpty { return true }
            let text = searchIndex[row.id] ?? keywords(row, date: dayLabel(row["date"].string))
            return text.localizedStandardContains(query)
        }
    }

    private func keywords(_ row: JSON, date: String) -> String {
        let bank = store.account(row["accountId"].string)
        let code = bank["currency"].string
        return [
            row["payee"].string, row["rawPayee"].string, bank["name"].string, code,
            row["date"].string, date, store.category(row["categoryId"].string)["name"].string,
            row["reference"].string, row["note"].string, moneyText(row["amount"].int, code),
            store.money(row["amount"].int, code),
        ].joined(separator: " ")
    }

    var body: some View {
        NavigationStack {
            List {
                if stale {
                    ContentUnavailableView(
                        "Transactions Changed", systemImage: "arrow.clockwise",
                        description: Text("Reopen the picker to refresh."))
                } else if loading {
                    ProgressView("Finding transactions…")
                } else if let failure {
                    Text(failure).foregroundStyle(Color.budgetNegative)
                } else {
                    let showUnits = self.showUnits
                    if let first, !request.newSource || first["amount"].int != 0 {
                        Section {
                            TransferLeg(row: first, showCurrency: showUnits)
                                .listRowBackground(Color.budgetCard)
                        } footer: {
                            if let old = request.previous {
                                Text("Replacing \(old["payee"].string) · \(dayLabel(old["date"].string))")
                            }
                        }
                    }
                    let matches = visible
                    if matches.isEmpty {
                        empty
                    } else {
                        Section {
                            ForEach(matches) { row in
                                Button {
                                    select(row)
                                } label: {
                                    TransferLeg(row: row, showCurrency: showUnits)
                                }
                                .buttonStyle(.plain)
                                .listRowBackground(Color.budgetCard)
                                .accessibilityIdentifier("transfers.choice." + row.id)
                            }
                        } header: {
                            if let first {
                                Text(first["amount"].int > 0 ? "Choose a withdrawal" : "Choose a deposit")
                                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                                    .textCase(nil)
                            }
                        }
                    }
                }
            }
            .listSectionSpacing(12)
            .contentMargins(.top, 14, for: .scrollContent)
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .searchable(
                text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search transactions"
            )
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if anchor == nil {
                        Button("Cancel") { dismiss() }
                    } else {
                        Button("Back", systemImage: "chevron.backward") {
                            anchor = nil
                            reset()
                        }
                    }
                }
                if accounts.count > 1 {
                    ToolbarItem(placement: .primaryAction) {
                        Menu {
                            Picker("Account", selection: $account) {
                                Text("All Accounts").tag("")
                                ForEach(accounts) { bank in Text(bank["name"].string).tag(bank.id) }
                            }
                        } label: {
                            Label(
                                "Filter by Account",
                                systemImage: account.isEmpty
                                    ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                        }.accessibilityIdentifier("transfers.accountFilter")
                    }
                }
            }
            .disabled(saving)
            .task(id: first?.id) { await load() }
            .ledgerError($saveFailure)
            .alert(
                request.previous == nil ? "Link transactions?" : "Change match?",
                isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
                presenting: confirmation
            ) { row in
                Button(request.previous == nil ? "Link" : "Change") {
                    commit(row)
                }.accessibilityIdentifier("transfers.confirm")
                Button("Cancel", role: .cancel) {}
            } message: { row in
                Text(confirmationText(row))
            }
        }
        .interactiveDismissDisabled(saving)
        .presentationDetents(textSize.isAccessibilitySize ? [.large] : [.fraction(0.66), .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder private var empty: some View {
        if !search.ledgerTrim.isEmpty || !account.isEmpty {
            ContentUnavailableView {
                Label("No Results", systemImage: "magnifyingglass")
            } actions: {
                Button(account.isEmpty ? "Clear Search" : "Clear Filters") { reset() }
                    .buttonStyle(.bordered).controlSize(.large)
            }
        } else if let first {
            ContentUnavailableView(
                "No Matches", systemImage: "arrow.left.arrow.right",
                description: Text(
                    first["amount"].int > 0
                        ? "No matching withdrawal in another account." : "No matching deposit in another account."))
        } else {
            ContentUnavailableView("No Unlinked Transactions", systemImage: "arrow.left.arrow.right")
        }
    }

    private func reset() {
        search = ""
        account = ""
    }
    private func load() async {
        searchIndex.removeAll()
        do {
            let ids = try store.evaluate("transferOptions", [store.data] + current.arguments)
            let rows = Dictionary(store.data["transactions"].array.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            candidates = ids.array.compactMap { rows[$0.string] }
            let accountIDs = Set(candidates.map { $0["accountId"].string })
            accounts = store.data["accounts"].array.filter { accountIDs.contains($0.id) }
            failure = nil
        } catch {
            failure = error.localizedDescription
            loading = false
            return
        }
        loading = false
        // Make the list usable immediately. Format each date and amount just
        // once per picker, yielding to taps and scrolling on longer registers.
        var index: [String: String] = [:]
        var dates: [String: String] = [:]
        for (offset, row) in candidates.enumerated() {
            if offset.isMultiple(of: 100) {
                await Task.yield()
                guard !Task.isCancelled else { return }
            }
            let date = row["date"].string
            if dates[date] == nil { dates[date] = dayLabel(date) }
            index[row.id] = keywords(row, date: dates[date] ?? date)
        }
        searchIndex = index
    }
    private func select(_ row: JSON) {
        guard !stale, !saving else { return }
        if first == nil {
            loading = true
            anchor = row
            reset()
        } else if let choose {
            choose(row)
            dismiss()
        } else {
            confirmation = row
        }
    }

    private func confirmationText(_ row: JSON) -> String {
        guard let first else { return "" }
        func line(_ leg: JSON) -> String {
            let bank = store.account(leg["accountId"].string)
            let code = bank["currency"].string
            let sign = leg["amount"].int > 0 ? "+" : ""
            let amount = store.money(leg["amount"].int, code)
            let unit = showUnits && !amount.contains(code) ? " " + code : ""
            return "\(bank["name"].string) · \(sign)\(amount)\(unit) · \(dayLabel(leg["date"].string))"
        }
        let result =
            request.previous == nil
            ? "Keeps both entries. Excludes them from income and spending."
            : "Restores the previous entry’s original details."
        return "\(line(first))\n\(line(row))\n\n\(result)"
    }
    private func commit(_ row: JSON) {
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.link(current, to: row)
                dismiss()
            } catch { saveFailure = error.localizedDescription }
        }
    }
}
