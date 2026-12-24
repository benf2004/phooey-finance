import SwiftUI

struct FirstAccountPrompt: View {
    @Environment(BudgetStore.self) private var store
    let add: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "wallet.bifold.fill")
                .font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(true)
            if store.canEdit {
                if !store.online {
                    Text("Reconnect to add an account.").foregroundStyle(Color.budgetMuted)
                }
                Button(action: add) {
                    Label("Add Account", systemImage: "plus")
                        .labelStyle(.titleAndIcon)
                        .font(.headline).frame(minHeight: 24)
                }
                .controlSize(.large).buttonStyle(.borderedProminent)
                .disabled(!store.planWritable)
                .accessibilityIdentifier("account.first")
            } else {
                Text("No Accounts").font(.headline)
            }
        }
        .frame(maxWidth: .infinity)
        .multilineTextAlignment(.center)
        .padding(.vertical, 20)
    }
}

struct AccountsScreen: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.budgetPreferenceRevision) private var preferences
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var wide = false
    @State private var recentAccount = ""
    @State private var addAccount = false
    @State private var addTransaction = false
    @State private var balances = [String: JSON]()
    @State private var totals = [String: JSON]()
    @State private var error: String?
    private var accounts: [JSON] { store.data["accounts"].array }
    private var currencies: [String] { Set(accounts.map { $0["currency"].string }).sorted() }
    private var canChange: Bool { store.canEdit && store.online && !store.busy }
    private var matchBadge: Text? {
        let page = store.result["transferMatches"]
        let items = page["items"].array
        let count = items.filter { $0["kind"].string == "suggestion" }.count
        guard count > 0 else { return nil }
        return page["more"].bool && count == items.count ? Text("\(count)+") : Text("\(count)")
    }

    var body: some View {
        HStack(spacing: 0) {
            accountsList
            if wide && !accounts.isEmpty {
                Divider()
                recentActivity
            }
        }
        .background(Color.budgetCanvas)
        .onGeometryChange(for: Bool.self) {
            $0.size.width >= 750 && !typeSize.isAccessibilitySize
        } action: {
            wide = $0
        }
        .navigationTitle("Accounts")
        .sheet(isPresented: $addTransaction) { TransactionEditor(accountID: recentAccount) }
    }

    private var recentActivity: some View {
        let records = store.data["transactions"].array.filter {
            recentAccount.isEmpty || $0["accountId"].string == recentAccount
        }.sorted { $0["date"].string > $1["date"].string }
        return List {
            Section {
                Picker(selection: $recentAccount) {
                    Text("All Accounts").tag("")
                    ForEach(accounts) { Text($0["name"].string).tag($0.id) }
                } label: {
                    Text("Recent Activity").font(.title3.bold()).foregroundStyle(Color.budgetInk)
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44)
            }
            .listRowBackground(Color.budgetCard)
            Section {
                if records.isEmpty {
                    ContentUnavailableView {
                        Label("No Transactions", systemImage: "list.bullet.rectangle")
                    } actions: {
                        if store.canEdit
                            && accounts.contains(where: {
                                !$0["archived"].bool && (recentAccount.isEmpty || $0.id == recentAccount)
                            })
                        {
                            Button("Add Transaction", systemImage: "plus") { addTransaction = true }
                                .buttonStyle(.borderedProminent).controlSize(.large).disabled(store.busy)
                        }
                    }
                }
                ForEach(Array(records.prefix(20))) { row in
                    NavigationLink {
                        TransactionDetail(entry: row)
                    } label: {
                        TransactionRow(entry: row)
                    }
                }
                if !records.isEmpty {
                    NavigationLink("All Transactions") { TransactionRegister(accountID: recentAccount) }
                }
            }
            .listRowBackground(Color.budgetCard)
        }
        .listSectionSpacing(16)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .onChange(of: accounts) {
            if !recentAccount.isEmpty && store.account(recentAccount).isNull { recentAccount = "" }
        }
    }

    private var accountsList: some View {
        let units = currencies
        let hideArchived = preferenceValue(store, "archive") == "hide"
        let shown = Dictionary(grouping: accounts.filter { !$0["archived"].bool || !hideArchived }) {
            $0["currency"].string
        }
        let visibleUnits = shown.keys.sorted()
        return List {
            if accounts.isEmpty {
                FirstAccountPrompt { addAccount = true }
                    .listRowBackground(Color.budgetCard)
            }
            Section {
                if units.count == 1, let unit = units.first, !shown.isEmpty {
                    balanceSummary(totals[unit] ?? .null, unit)
                }
                NavigationLink {
                    TransactionRegister()
                } label: {
                    Label("Transactions", systemImage: "list.bullet.rectangle")
                        .font(.headline).foregroundStyle(Color.accentColor)
                }
                .accessibilityIdentifier("accounts.transactions")
            }
            .listRowBackground(Color.budgetCard)
            if let error {
                Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(Color.budgetNegative)
                    .listRowBackground(Color.budgetCard)
            }
            if !accounts.isEmpty && shown.isEmpty {
                Section {
                    Text("All accounts are archived. Show them in Preferences.")
                        .foregroundStyle(Color.budgetMuted)
                } header: {
                    balanceHeader
                }
                .listRowBackground(Color.budgetCard)
            }
            ForEach(visibleUnits, id: \.self) { unit in
                Section {
                    if units.count > 1 { balanceSummary(totals[unit] ?? .null, unit) }
                    let list = (shown[unit] ?? []).sorted { $0["groupId"].string < $1["groupId"].string }
                    ForEach(list) { account in
                        NavigationLink {
                            AccountDetails(id: account.id, balance: balances[account.id] ?? .null)
                        } label: {
                            AccountLine(account: account, balance: balances[account.id] ?? .null)
                        }
                    }
                } header: {
                    if unit == visibleUnits.first { balanceHeader }
                }
                .listRowBackground(Color.budgetCard)
            }
            Section {
                NavigationLink {
                    TransferMatchesScreen()
                } label: {
                    Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                }
                .badge(matchBadge)
                .accessibilityHint("Review suggested transfers and linked entries.")
                .accessibilityIdentifier("accounts.transferMatches")
                NavigationLink {
                    MatchReview()
                } label: {
                    Label("Pending & Duplicates", systemImage: "rectangle.on.rectangle")
                }
                .badge(store.data["transactions"].array.filter { $0["pending"].bool && $0["transferId"].isNull }.count)
            }
            .listRowBackground(Color.budgetCard)
            Section {
                if store.isOwner {
                    NavigationLink {
                        BankConnections()
                    } label: {
                        Label("Bank Connections", systemImage: "building.columns")
                    }
                }
                NavigationLink {
                    OrganizeScreen()
                } label: {
                    Label("Organize", systemImage: "square.grid.2x2")
                }
                NavigationLink {
                    FileCenter()
                } label: {
                    Label("Import & Export", systemImage: "square.and.arrow.up")
                }
            }
            .listRowBackground(Color.budgetCard)
        }
        .listSectionSpacing(16)
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .refreshable { await store.refresh() }
        .sheet(isPresented: $addAccount) { AccountEditor() }
        .task(id: [store.household.id, String(store.data["revision"].int), store.today, String(preferences)]) {
            refreshBalances()
        }
    }

    private var balanceHeader: some View {
        let stacked = typeSize >= .xxLarge
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout())
        return layout {
            Text("Balances").font(.title3.bold()).foregroundStyle(Color.budgetInk)
            if store.canEdit {
                if !stacked { Spacer(minLength: 0) }
                Button {
                    addAccount = true
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "plus.circle.fill").accessibilityHidden(true)
                        Text("Add Account")
                    }
                    .font(.subheadline.weight(.medium)).foregroundStyle(Color.accentColor)
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .disabled(!canChange)
            }
        }
        .textCase(nil).listRowInsets(EdgeInsets())
    }

    private func balanceSummary(_ total: JSON, _ unit: String) -> some View {
        let cash = total["cash"]
        let netWorth = total["netWorth"]
        let worth = netWorth.isNull ? "Unavailable" : store.money(netWorth.int, unit)
        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Cash balance")
                    Spacer(minLength: 8)
                    Text(unit)
                }
                .font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                Text(cash.isNull ? "Unavailable" : store.money(cash.int, unit))
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                    .monospacedDigit().minimumScaleFactor(0.7).allowsTightening(true).lineLimit(2)
                    .foregroundStyle(cash.int < 0 ? Color.budgetNegative : Color.budgetInk)
            }
            .accessibilityElement(children: .combine)
            LabeledContent {
                Text(worth)
                    .font(.headline).monospacedDigit()
                    .lineLimit(worth.count <= 12 ? 1 : nil)
                    .minimumScaleFactor(0.65).allowsTightening(true)
                    .foregroundStyle(netWorth.int < 0 ? Color.budgetNegative : Color.budgetInk)
            } label: {
                Text("Net worth").foregroundStyle(Color.budgetMuted)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .redacted(reason: total.isNull && error == nil ? .placeholder : [])
        .padding(.vertical, 9)
    }

    private func refreshBalances() {
        balances = [:]
        totals = [:]
        error = nil
        let posted = store.data["transactions"].array.filter { !$0["pending"].bool }
        do {
            for unit in currencies {
                let members = accounts.filter { $0["currency"].string == unit }
                let value = try store.evaluate(
                    "balancesAt", [store.data, .array(members), .array(posted), .string(store.today), .string(unit)])
                totals[unit] = value
                for row in value["balances"].array { balances[row["accountId"].string] = row["balance"] }
            }
        } catch { self.error = error.localizedDescription }
    }
}

private struct AccountLine: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.budgetPreferenceRevision) private var preferences
    let account: JSON
    let balance: JSON
    var isDetail = false

    private var kind: String { account["kind"].string }
    private var unit: String { account["currency"].string }
    private var amount: String { balance.isNull ? "—" : store.money(balance.int, unit) }
    private var detail: String {
        [
            account["archived"].bool ? "Archived" : "", account["groupId"].string,
            account["providerId"].string.isEmpty ? "" : "Connected",
            Ledger.kinds[kind] ?? kind, account["excluded"].bool ? "Excluded" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        let _ = preferences
        let compact = preferenceValue(store, "density") == "compact"
        let stacked = typeSize >= .xxLarge || amount.count > 15
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 6))
        HStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                LedgerSymbol(
                    icon: Ledger.accountSymbols[kind] ?? "wallet.bifold", color: .accentColor,
                    initials: account["logo"].string)
            }
            VStack(alignment: .leading, spacing: 3) {
                if isDetail {
                    balanceText
                } else {
                    layout {
                        Text(account["name"].string)
                            .font(.body.weight(.medium)).foregroundStyle(Color.budgetInk)
                            .allowsTightening(true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        balanceText.layoutPriority(1)
                    }
                }
                Text(detail).font(.subheadline).foregroundStyle(Color.budgetMuted)
                if account["includeCredit"].bool && !account["creditLimit"].isNull && !balance.isNull {
                    Text("\(store.money(account["creditLimit"].int + balance.int, unit)) credit available")
                        .font(.footnote).foregroundStyle(Color.budgetMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 44)
        .padding(.vertical, compact ? 0 : 2)
        .accessibilityElement(children: .combine)
    }

    private var balanceText: some View {
        Text(amount)
            .font(isDetail ? .title.bold() : .callout.weight(.semibold)).monospacedDigit()
            .foregroundStyle(balance.int < 0 ? Color.budgetNegative : Color.budgetInk)
            .minimumScaleFactor(0.75)
            .accessibilityLabel(balance.isNull ? "Balance unavailable" : "Balance, \(amount)")
    }
}

private struct AccountDetails: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let id: String
    let balance: JSON
    @State private var editing = false
    @State private var reconciling = false
    @State private var deleting = false
    @State private var adding = false
    @State private var impact: JSON = .null
    private var account: JSON { store.account(id) }
    var body: some View {
        List {
            Section {
                AccountLine(account: account, balance: balance, isDetail: true)
                if !account["creditLimit"].isNull {
                    LabeledContent(
                        "Credit limit", value: store.money(account["creditLimit"].int, account["currency"].string))
                }
                if account["providerId"].string.isEmpty {
                    LabeledContent(
                        "Opening balance", value: store.money(account["balance"].int, account["currency"].string))
                    LabeledContent("Opening date", value: dayLabel(account["date"].string))
                } else {
                    LabeledContent("Bank balance as of", value: dayLabel(account["date"].string))
                }
            }
            .listRowBackground(Color.budgetCard)
            Section {
                NavigationLink {
                    TransactionRegister(accountID: id)
                } label: {
                    Label("Transactions", systemImage: "list.bullet")
                }
                if !account["archived"].bool && store.canEdit {
                    Button {
                        adding = true
                    } label: {
                        Label("Add Transaction", systemImage: "plus.circle")
                    }
                    if account["providerId"].string.isEmpty {
                        Button {
                            reconciling = true
                        } label: {
                            Label("Reconcile", systemImage: "checkmark.seal")
                        }.disabled(!store.online)
                    }
                }
            }
            .listRowBackground(Color.budgetCard)
            let history = store.data["observations"].array.filter { $0["accountId"].string == id }.sorted {
                $0["date"].string > $1["date"].string
            }
            if !history.isEmpty {
                Section("Statement balances") {
                    ForEach(history, id: \.self) { row in
                        LabeledContent(
                            dayLabel(row["date"].string),
                            value: store.money(row["balance"].int, account["currency"].string))
                    }
                }
                .listRowBackground(Color.budgetCard)
            }
            if store.canEdit {
                Section {
                    Button("Edit Account") { editing = true }
                    if store.isOwner {
                        Button("Delete Account", role: .destructive) {
                            do {
                                impact = try store.evaluate("accountImpact", [store.data, .string(id)])
                                deleting = true
                            } catch { store.error = error.localizedDescription }
                        }
                    }
                }
                .listRowBackground(Color.budgetCard)
                .disabled(!store.online)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .contentMargins(.bottom, 24, for: .scrollContent)
        .navigationTitle(account["name"].string)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $editing) { AccountEditor(account: account) }
        .sheet(isPresented: $reconciling) { ReconcileAccount(account: account) }
        .sheet(isPresented: $adding) { TransactionEditor(accountID: id) }
        .sheet(isPresented: $deleting, onDismiss: { if store.account(id).id.isEmpty { dismiss() } }) {
            DeleteAccount(account: account, impact: impact)
        }
    }
}

struct AccountEditor: View {
    @Environment(BudgetStore.self) private var store
    var account: JSON? = nil
    @State private var item: JSON = [:]
    @State private var opening = ""
    @State private var limit = ""
    private var bank: Bool { !(account?["providerId"].string ?? "").isEmpty }
    var body: some View {
        LedgerForm(
            title: account == nil ? "Add Account" : "Edit Account", disabled: item["name"].string.ledgerTrim.isEmpty,
            keyboardDone: true, action: save
        ) {
            Section {
                LedgerField("Account name", $item.ledgerString("name"), hint: "Required")
                Picker("Type", selection: $item.ledgerString("kind")) {
                    ForEach(["cash", "credit", "asset", "loan"], id: \.self) { key in
                        Text(Ledger.kinds[key] ?? key).tag(key)
                    }
                }
                LedgerChooser(
                    title: "Currency", selection: $item.ledgerString("currency"), choices: Ledger.currencies,
                    allowEmpty: false
                )
                .disabled(account != nil)
            }
            if bank {
                Label("Bank balance synced", systemImage: "building.columns")
                    .foregroundStyle(Color.budgetMuted)
            } else {
                Section {
                    LedgerField("Opening balance", $opening, hint: "0", keyboard: .numbersAndPunctuation)
                    DatePicker(
                        "Opening date", selection: $item.ledgerDate("date", fallback: store.today),
                        displayedComponents: .date)
                } footer: {
                    Text("Use the balance before transactions on the opening date. Use a minus sign for debt.")
                }
            }
            if item["kind"].string == "credit" {
                Section {
                    LedgerField("Credit limit", $limit, keyboard: .decimalPad)
                    Toggle("Show Available Credit", isOn: $item.ledgerBool("includeCredit"))
                }
            }
            Section {
                LedgerField("Group", $item.ledgerString("groupId"), hint: "Home / Checking")
                LedgerField("Initials", $item.ledgerString("logo"))
                Toggle("Exclude from Budget and Reports", isOn: $item.ledgerBool("excluded"))
                if account != nil { Toggle("Archive Account", isOn: $item.ledgerBool("archived")) }
            }
        }
        .onAppear {
            guard item.id.isEmpty else { return }
            item =
                account ?? [
                    "id": .string(newID()), "currency": .string(store.currency), "kind": "cash",
                    "date": .string(store.today),
                ]
            let unit = item["currency"].string
            opening = moneyText(item["balance"].int, unit)
            if !item["creditLimit"].isNull { limit = moneyText(item["creditLimit"].int, unit) }
        }
    }
    private func save() async throws {
        var value = item
        let currency = item["currency"].string
        if item["archived"].bool && !(account?["archived"].bool ?? false)
            && store.data["bills"].array.contains(where: {
                ($0["accountId"].string == item.id || $0["toAccountId"].string == item.id)
                    && (!$0["repeat"].isNull || $0["due"].string >= store.today)
            })
        {
            throw BudgetFailure("Move upcoming payments to another account first.")
        }
        value["precision"] = try store.evaluate("currencyDigits", [.string(currency)])
        if !bank { value["balance"] = .int(try Ledger.amount(opening, currency: currency, signed: true)) }
        value.remove("creditLimit")
        if item["kind"].string == "credit" && !limit.isEmpty {
            value["creditLimit"] = .int(try Ledger.amount(limit, currency: currency, signed: true))
        }
        try await store.save(["kind": "account", "value": value])
    }
}

private struct ReconcileAccount: View {
    @Environment(BudgetStore.self) private var store
    let account: JSON
    @State private var statement = ""
    @State private var date = Date()
    private var unit: String { account["currency"].string }
    private var actual: Int {
        let through = isoDay(date)
        return store.data["transactions"].array.reduce(account["balance"].int) { sum, t in
            guard t["accountId"].string == account.id, !t["pending"].bool,
                t["date"].string >= account["date"].string, t["date"].string <= through
            else { return sum }
            return sum + t["amount"].int
        }
    }
    var body: some View {
        LedgerForm(
            title: "Reconcile", label: "Reconcile",
            disabled: statement.isEmpty || isoDay(date) < account["date"].string,
            keyboardDone: true, action: {
                let amount = try Ledger.amount(statement, currency: unit, signed: true)
                try await store.save([
                    "kind": "reconcile", "accountId": .string(account.id), "balance": .int(amount),
                    "date": .string(isoDay(date)),
                ])
            }
        ) {
            Section(account["name"].string) {
                DatePicker("Statement date", selection: $date, displayedComponents: .date)
                LedgerField("Statement balance", $statement, hint: unit, keyboard: .numbersAndPunctuation)
            }
            Section {
                LabeledContent("Posted balance", value: store.money(actual, unit))
                if let amount = minorUnits(statement, unit) {
                    LabeledContent("Adjustment", value: store.money(amount - actual, unit))
                }
            } footer: {
                Text("Budget records the difference as an adjustment. Pending entries are excluded.")
            }
        }
        .onAppear { date = dayDate(store.today) }
    }
}

private struct DeleteAccount: View {
    @Environment(BudgetStore.self) private var store
    let account: JSON
    let impact: JSON
    @State private var name = ""
    private var blocked: Bool {
        !account["providerId"].isNull || impact["bills"].int > 0 || impact["assets"].int > 0 || impact["linked"].bool
    }
    var body: some View {
        LedgerForm(
            title: "Delete Account", label: "Delete", disabled: blocked || name != account["name"].string,
            action: {
                try await store.save(["kind": "deleteAccount", "id": .string(account.id), "name": .string(name)])
            }
        ) {
            Section {
                LabeledContent("Transactions", value: String(impact["rows"].int))
                LabeledContent("Schedules", value: String(impact["bills"].int))
                LabeledContent("Assets", value: String(impact["assets"].int))
            }
            if blocked {
                Text("Resolve linked records or archive this account to keep its history.")
            } else {
                Section {
                    Text(
                        "Permanently delete \(account["name"].string), its transactions, rules and templates? This can’t be undone."
                    )
                    TextField("Enter the account name", text: $name)
                }
            }
        }
    }
}
