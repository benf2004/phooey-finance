import SwiftUI

// Keep the engine’s matching decisions intact. A pair refers to records in the same
// ledger revision, so an old confirmation can never apply to newly edited amounts.
struct TransferPair: Identifiable {
    let outgoing: JSON
    let incoming: JSON
    let kind: String
    let canUnlink: Bool
    let revision: JSON
    var id: [String] { [outgoing.id, incoming.id] }
    var suggestion: Bool { kind == "suggestion" }
    var title: String {
        if suggestion { return "Suggested" }
        if kind == "automatic" { return "Linked automatically" }
        return canUnlink ? "Linked manually" : "Transfer"
    }

    init?(item: JSON, rows: [String: JSON], revision: JSON) {
        guard let outgoing = rows[item["outgoing"].string], let incoming = rows[item["incoming"].string],
            outgoing.id != incoming.id
        else { return nil }
        self.outgoing = outgoing
        self.incoming = incoming
        self.kind = item["kind"].string
        self.canUnlink = item["canUnlink"].bool
        self.revision = revision
    }

    init(first: JSON, second: JSON, revision: JSON) {
        outgoing = first["amount"].int < 0 ? first : second
        incoming = first["amount"].int < 0 ? second : first
        self.kind = "suggestion"
        self.canUnlink = false
        self.revision = revision
    }

    enum Change: String {
        case link = "linkTransfer"
        case dismiss = "dismissMatch"
        case unlink = "unlinkTransfer"
        var label: String {
            switch self {
            case .link: "Link"
            case .dismiss: "Dismiss"
            case .unlink: "Unlink"
            }
        }
    }
    func command(_ change: Change, revision latest: JSON) throws -> JSON {
        guard revision == latest else { throw BudgetFailure("Transactions changed. Review this pair again.") }
        guard change == .unlink ? (!suggestion && canUnlink) : suggestion else {
            throw BudgetFailure("This action is no longer available.")
        }
        return ["kind": .string(change.rawValue), "left": outgoing["id"], "right": incoming["id"]]
    }
}

struct TransferMatchesScreen: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var wide = false
    @State private var selected: JSON?
    @State private var explaining = false

    var body: some View {
        List {
            TransferSections(wide: wide, select: { selected = $0 })
        }
        .listSectionSpacing(16)
        .navigationTitle("Transfer Matches")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await store.refresh() }
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationDestination(item: $selected) { TransactionDetail(entry: $0) }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("How Matching Works", systemImage: "info.circle") { explaining = true }
                    .popover(isPresented: $explaining) {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                Text("Transfer Matches").font(.title2.bold())
                                Text(
                                    "Budget can link payments automatically when there’s only one match between two accounts. The amounts and currency must match, and the payments must post within three days of each other."
                                )
                                Text(
                                    "You can review suggestions and link other payments yourself. Linked transfers don’t count as income or spending."
                                )
                                Text("Find a Match searches all dates, including dismissed suggestions.")
                            }.padding(24)
                        }
                        .frame(idealWidth: 360, idealHeight: 380)
                        .presentationDetents([.medium, .large])
                        .presentationDragIndicator(.visible)
                    }
            }
        }
    }
}

private enum TransferFilter: String, CaseIterable {
    case all, suggestion, automatic, manual
    var label: String {
        switch self {
        case .all: "All"
        case .suggestion: "Suggested"
        case .automatic: "Automatic"
        case .manual: "Manual"
        }
    }
}

/// Used in both the register and a single transaction. In the latter, show only
/// the other side, including the actual account and posting date.
struct TransferSections: View {
    @Environment(BudgetStore.self) private var store
    var entry: JSON? = nil
    var wide = false
    var select: ((JSON) -> Void)?
    @State private var filter = TransferFilter.all
    @State private var pairs = [TransferPair]()
    @State private var offset = 0
    @State private var more = false
    @State private var eligible = false
    @State private var error: String?
    @State private var loaded: JSON = .null

    private var request: JSON {
        [store.data["revision"], .string(entry?.id ?? ""), .string(filter.rawValue)]
    }
    private var picker: some View {
        Picker("Show", selection: $filter) {
            ForEach(TransferFilter.allCases, id: \.self) { choice in
                Text(choice.label).tag(choice)
            }
        }.accessibilityIdentifier("transfers.filter")
    }
    var body: some View {
        Section {
            if entry == nil {
                if wide {
                    picker.pickerStyle(.segmented)
                } else {
                    picker.pickerStyle(.menu)
                }
            }
            if loaded != request {
                ProgressView("Checking transfers…")
            } else {
                if let error { Text(error).foregroundStyle(Color("SupportingText")) }
                if store.canEdit && (entry == nil || eligible) {
                    NavigationLink {
                        TransferFinder(initialID: entry?.id ?? "")
                    } label: {
                        Label("Find a Match", systemImage: "magnifyingglass")
                    }
                    .disabled(!store.online)
                    .accessibilityIdentifier("transfers.find")
                }
                if entry == nil && store.result["transferMatches"]["needsScan"].bool {
                    Label(
                        store.canEdit
                            ? store.transferScanIssue ?? "Waiting to match earlier transactions on sync."
                            : "An editor can sync earlier matches.",
                        systemImage: "clock"
                    ).font(.subheadline).foregroundStyle(Color("SupportingText"))
                }
            }
        }
        .task(id: request) { load(append: false) }

        if loaded == request {
            if entry == nil && pairs.isEmpty && error == nil {
                ContentUnavailableView {
                    Label(
                        filter == .suggestion ? "No Suggestions" : "No Transfers Found",
                        systemImage: "arrow.left.arrow.right")
                } actions: {
                    if filter != .all {
                        Button("Show All Transfers") { filter = .all }
                    }
                }
            }
            ForEach(pairs) { pair in
                Section {
                    if wide, entry == nil, let select {
                        HStack(spacing: 16) {
                            side(pair.outgoing, select)
                            Image(systemName: "arrow.forward")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                            side(pair.incoming, select)
                        }
                    } else {
                        if entry?.id != pair.outgoing.id { leg(pair.outgoing) }
                        if entry?.id != pair.incoming.id { leg(pair.incoming) }
                    }
                    if store.canEdit && (pair.suggestion || pair.canUnlink) {
                        MatchActions(title: pair.title) {
                            if pair.suggestion {
                                TransferAction(pair: pair, change: .dismiss)
                                TransferAction(pair: pair, change: .link)
                            } else {
                                TransferAction(pair: pair, change: .unlink)
                            }
                        }
                    }
                } header: {
                    if !store.canEdit || (!pair.suggestion && !pair.canUnlink) { Text(pair.title) }
                } footer: {
                    if entry != nil && !pair.suggestion {
                        Text("Excluded from income and spending in both accounts.")
                    }
                }
            }
            if more { Button("Show More Matches") { load(append: true) } }
        }
    }

    private func leg(_ row: JSON) -> some View {
        NavigationLink {
            TransactionDetail(entry: row)
        } label: {
            TransferLeg(row: row)
        }
    }

    // Independent buttons keep the two destinations distinct in a single wide list row.
    private func side(_ row: JSON, _ select: @escaping (JSON) -> Void) -> some View {
        Button {
            select(row)
        } label: {
            HStack {
                TransferLeg(row: row)
                Image(systemName: "chevron.forward")
                    .font(.footnote.bold()).foregroundStyle(.tertiary).accessibilityHidden(true)
            }.frame(maxWidth: .infinity).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func load(append: Bool) {
        if !append {
            offset = 0
            pairs.removeAll()
            more = false
            eligible = false
        }
        defer { loaded = request }
        do {
            let page: JSON
            if entry == nil && filter == .all && offset == 0 && !store.result["transferMatches"].isNull {
                page = store.result["transferMatches"]
            } else {
                page = try store.evaluate(
                    "transferMatches",
                    [
                        store.data, .string(entry?.id ?? ""), .int(offset), .string(filter.rawValue),
                    ])
            }
            let rows = Dictionary(
                store.data["transactions"].array.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let items = page["items"].array
            let revision = store.data["revision"]
            pairs.append(contentsOf: items.compactMap { TransferPair(item: $0, rows: rows, revision: revision) })
            eligible = page["eligible"].bool
            more = page["more"].bool && !items.isEmpty
            offset += items.count
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}

struct MatchActions<Actions: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let title: String
    @ViewBuilder var actions: () -> Actions

    var body: some View {
        let layout =
            typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            Text(title).font(.subheadline).foregroundStyle(Color("SupportingText"))
                .frame(maxWidth: .infinity, alignment: .leading)
            actions()
        }
    }
}

private struct TransferLeg: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var size
    let row: JSON
    var showCurrency = false
    private var source: String {
        if row.bankEntry { return "Bank sync" }
        return row["source"].string == "csv" ? "Import" : "Manual"
    }
    var body: some View {
        let account = store.account(row["accountId"].string)
        let value = row["amount"].int
        let code = account["currency"].string
        let amount = (value > 0 ? "+" : "") + store.money(value, code)
        let category =
            row["transferOrigin"]["categoryId"].isNull ? row["categoryId"] : row["transferOrigin"]["categoryId"]
        let details = [
            dayLabel(row["date"].string),
            store.category(category.string)["name"].string,
            source == "Manual" ? "" : source,
            (showCurrency || code != store.currency) && !amount.contains(code) ? code : "",
        ].filter { !$0.isEmpty }.joined(separator: " · ")
        HStack(spacing: 11) {
            if !size.isAccessibilitySize {
                let kind = account["kind"].string
                LedgerSymbol(
                    icon: Ledger.accountSymbols[kind] ?? "wallet.bifold.fill",
                    color: Ledger.accountColors[kind] ?? .accentColor, initials: account["logo"].string)
            }
            VStack(alignment: .leading, spacing: 3) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(account["name"].string).frame(maxWidth: .infinity, alignment: .leading)
                        Text(amount).monospacedDigit()
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(account["name"].string)
                        Text(amount).monospacedDigit()
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(.body.weight(.medium))
                if !row["payee"].string.isEmpty {
                    Text(row["payee"].string).font(.subheadline)
                }
                Text(details).font(.caption).foregroundStyle(Color("SupportingText"))
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityValue(
            [value < 0 ? "Outgoing" : "Incoming", source == "Manual" ? source : ""]
                .filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

private struct TransferAction: View {
    @Environment(BudgetStore.self) private var store
    let pair: TransferPair
    let change: TransferPair.Change
    var onSuccess: () -> Void = {}
    @State private var confirmation: TransferPair?
    @State private var error: String?

    private var title: String {
        switch change {
        case .link: "Link these transactions?"
        case .dismiss: "Dismiss this suggestion?"
        case .unlink: "Unlink this transfer?"
        }
    }

    private func message(_ pair: TransferPair) -> String {
        let from = store.account(pair.outgoing["accountId"].string)
        let to = store.account(pair.incoming["accountId"].string)
        let crossCurrency = to["currency"] != from["currency"]
        func summaryLine(_ row: JSON, _ account: JSON) -> String {
            let code = account["currency"].string
            let amount = store.money(abs(row["amount"].int), code)
            let unit = crossCurrency && !amount.contains(code) ? " \(code)" : ""
            return "\(account["name"].string) · \(amount)\(unit) · \(dayLabel(row["date"].string))"
        }
        let summary = "From \(summaryLine(pair.outgoing, from))\nTo \(summaryLine(pair.incoming, to))\n\n"
        switch change {
        case .link:
            return summary + (crossCurrency ? "Check both amounts and currencies. " : "")
                + "Both accounts keep their balances. This pair will no longer count as income or spending."
        case .dismiss: return summary + "Both entries stay separate. You can still link them by searching all dates."
        case .unlink:
            return summary
                + "Restore the original transaction types and categories. Budget won’t automatically link this pair again."
        }
    }

    private var action: some View {
        Button {
            confirmation = pair
        } label: {
            Text(change.label).frame(minWidth: 44)
        }
    }

    var body: some View {
        Group {
            if change == .link {
                action.buttonStyle(.borderedProminent)
            } else {
                action.buttonStyle(.bordered)
            }
        }
        .controlSize(.large)
        .accessibilityLabel(change.label)
        .disabled(!store.canEdit || !store.online || store.busy)
        .accessibilityIdentifier("transfers." + change.label.lowercased())
        .confirmationDialog(
            title,
            isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
            titleVisibility: .visible, presenting: confirmation
        ) { snapshot in
            Button(change.label) {
                Task {
                    do {
                        let action = try snapshot.command(change, revision: store.data["revision"])
                        try await store.save(action)
                        onSuccess()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: { snapshot in
            Text(message(snapshot))
        }
        .ledgerError($error)
    }
}

private struct TransferFinder: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let initialID: String
    @State private var chosen = ""
    @State private var search = ""
    @State private var crossCurrency = false
    @State private var candidates = [JSON]()
    @State private var first: JSON?
    @State private var error: String?
    @State private var loaded: JSON = .null
    private var entryID: String { initialID.isEmpty ? chosen : initialID }
    private var request: JSON { [store.data["revision"], .string(entryID)] }
    private var currency: String { store.account(first?["accountId"].string ?? "")["currency"].string }
    private var hasOtherCurrencies: Bool {
        candidates.contains { store.account($0["accountId"].string)["currency"].string != currency }
    }

    @ViewBuilder private var noResults: some View {
        if !search.ledgerTrim.isEmpty {
            ContentUnavailableView {
                Label("No Results", systemImage: "magnifyingglass")
            } actions: {
                Button("Clear Search") { search = "" }
            }
        } else if first != nil {
            ContentUnavailableView(
                "No Matches", systemImage: "arrow.left.arrow.right",
                description: Text("No opposite payment in another account."))
        } else {
            ContentUnavailableView(
                "No Available Transactions", systemImage: "arrow.left.arrow.right",
                description: Text("Only posted, unlinked payments without splits are eligible."))
        }
    }

    private var visible: [JSON] {
        let query = search.ledgerTrim
        let code = currency
        return candidates.filter { row in
            let account = store.account(row["accountId"].string)
            if first != nil && !crossCurrency && code != account["currency"].string { return false }
            if query.isEmpty { return true }
            return [
                row["payee"].string, row["rawPayee"].string, account["name"].string, row["date"].string,
                row["note"].string, moneyText(row["amount"].int, account["currency"].string),
            ]
            .contains { $0.localizedCaseInsensitiveContains(query) }
        }
    }
    var body: some View {
        List {
            if loaded != request {
                ProgressView("Finding transactions…")
            } else if let error {
                Text(error)
            } else if let first {
                Section {
                    TransferLeg(row: first, showCurrency: crossCurrency)
                    if hasOtherCurrencies {
                        Toggle("Include Other Currencies", isOn: $crossCurrency)
                    }
                } header: {
                    HStack {
                        Text("Selected")
                        Spacer()
                        if initialID.isEmpty {
                            Button("Change") { choose("") }
                                .accessibilityLabel("Choose Another Transaction")
                                .frame(minHeight: 44)
                        }
                    }.textCase(nil)
                } footer: {
                    if crossCurrency { Text("Check both amounts and currencies before linking.") }
                }
                let rows = visible
                if rows.isEmpty { noResults }
                ForEach(rows) { other in
                    Section {
                        let layout =
                            typeSize >= .xxLarge
                            ? AnyLayout(VStackLayout(alignment: .leading))
                            : AnyLayout(HStackLayout(spacing: 12))
                        layout {
                            TransferLeg(row: other, showCurrency: crossCurrency)
                            TransferAction(
                                pair: TransferPair(first: first, second: other, revision: loaded[0]), change: .link
                            ) {
                                dismiss()
                            }
                        }
                    }
                }
            } else {
                let rows = visible
                if rows.isEmpty { noResults }
                Section {
                    ForEach(rows) { row in
                        Button {
                            choose(row.id)
                        } label: {
                            TransferLeg(row: row).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle(entryID.isEmpty ? "Choose a Transaction" : "Find a Match")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(
            text: $search, placement: .navigationBarDrawer(displayMode: .always),
            prompt: "Account, payee, date or amount"
        )
        .task(id: request) { load() }
    }

    private func choose(_ id: String) {
        search = ""
        crossCurrency = false
        chosen = id
    }

    private func load() {
        defer { loaded = request }
        do {
            let rows = Dictionary(
                store.data["transactions"].array.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            first = rows[entryID]
            if !entryID.isEmpty && (first == nil || first?["transferId"].string.isEmpty == false) {
                throw BudgetFailure("This transaction changed. Return to the register to review it.")
            }
            let ids = try store.evaluate("transferCandidates", [store.data, .string(entryID)])
            candidates = ids.array.compactMap { rows[$0.string] }
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}
