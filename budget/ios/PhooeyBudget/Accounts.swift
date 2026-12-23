import SwiftUI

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
                Picker("Recent Activity", selection: $recentAccount) {
                    Text("All Accounts").tag("")
                    ForEach(accounts) { Text($0["name"].string).tag($0.id) }
                }
            }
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
                    NavigationLink("View All Transactions") { TransactionRegister(accountID: recentAccount) }
                }
            }
        }
        .listSectionSpacing(16)
        .onChange(of: accounts) {
            if !recentAccount.isEmpty && store.account(recentAccount).isNull { recentAccount = "" }
        }
    }

    private var accountsList: some View {
        let units = currencies
        return List {
            if accounts.isEmpty {
                ContentUnavailableView {
                    Label("No Accounts", systemImage: "wallet.bifold")
                } actions: {
                    if store.canEdit {
                        Button("Add Account", systemImage: "plus") { addAccount = true }
                            .buttonStyle(.borderedProminent).controlSize(.large).disabled(!canChange)
                    }
                }
            } else if units.count == 1, let unit = units.first, let total = totals[unit] {
                Section { balanceSummary(total, unit) }
            }
            Section {
                NavigationLink {
                    TransactionRegister()
                } label: {
                    Label("Transactions", systemImage: "list.bullet.rectangle")
                }
                NavigationLink {
                    TransferMatchesScreen()
                } label: {
                    Label("Transfer Matches", systemImage: "arrow.left.arrow.right")
                }
                .badge(matchBadge)
                .accessibilityIdentifier("accounts.transferMatches")
                NavigationLink {
                    MatchReview()
                } label: {
                    Label("Pending & Duplicates", systemImage: "rectangle.on.rectangle")
                }
                .badge(store.data["transactions"].array.filter { $0["pending"].bool && $0["transferId"].isNull }.count)
            }
            if let error { Text(error).foregroundStyle(Color("SupportingText")) }
            ForEach(units, id: \.self) { unit in
                let list = accounts.filter {
                    $0["currency"].string == unit
                        && (!$0["archived"].bool || preferenceValue(store, "archive") != "hide")
                }.sorted { $0["groupId"].string < $1["groupId"].string }
                if !list.isEmpty {
                    Section {
                        if units.count > 1, let total = totals[unit] { balanceSummary(total, unit) }
                        ForEach(list) { account in
                            NavigationLink {
                                AccountDetails(id: account.id, balance: balances[account.id] ?? .null)
                            } label: {
                                AccountLine(account: account, balance: balances[account.id] ?? .null)
                            }
                        }
                    } header: {
                        if units.count > 1 || unit != store.currency { Text(unit) }
                    }
                }
            }
            Section {
                if store.canEdit && !accounts.isEmpty {
                    Button {
                        addAccount = true
                    } label: {
                        Label("Add Account", systemImage: "plus.circle.fill")
                    }
                    .disabled(!canChange)
                }
                if store.isOwner && !store.isDemo {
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
        }
        .listSectionSpacing(16)
        .refreshable { await store.refresh() }
        .sheet(isPresented: $addAccount) { AccountEditor() }
        .task(id: [store.household.id, String(store.data["revision"].int), store.today, String(preferences)]) {
            refreshBalances()
        }
    }

    private func balanceSummary(_ total: JSON, _ unit: String) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) {
                summary(total, unit)
            }
            VStack(alignment: .leading, spacing: 12) { summary(total, unit) }
        }
        .padding(.vertical, 6)
    }

    @ViewBuilder private func summary(_ total: JSON, _ unit: String) -> some View {
        ForEach(["cash", "netWorth"], id: \.self) { key in
            VStack(alignment: .leading, spacing: 4) {
                Text(key == "cash" ? "Cash" : "Net worth").font(.subheadline).foregroundStyle(Color("SupportingText"))
                Text(total[key].isNull ? "—" : store.money(total[key].int, unit))
                    .font(.system(.title2, design: .rounded, weight: .semibold)).monospacedDigit()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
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
    let account: JSON
    let balance: JSON
    var isDetail = false
    var body: some View {
        let kind = account["kind"].string
        let unit = account["currency"].string
        let amount = balance.isNull ? "—" : store.money(balance.int, unit)
        let detail = [
            account["archived"].bool ? "Archived" : "", account["groupId"].string,
            account["providerId"].isNull ? "" : "Connected",
            Ledger.kinds[kind] ?? kind, account["excluded"].bool ? "Excluded" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
        HStack(spacing: 12) {
            if !typeSize.isAccessibilitySize {
                LedgerSymbol(
                    icon: Ledger.accountSymbols[kind] ?? "wallet.bifold",
                    color: Ledger.accountColors[kind] ?? .accentColor,
                    initials: account["logo"].string)
            }
            let layout =
                typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            layout {
                VStack(alignment: .leading, spacing: 3) {
                    if isDetail {
                        Text(amount).font(.system(.title, design: .rounded, weight: .semibold)).monospacedDigit()
                            .accessibilityLabel("Balance, \(amount)")
                    } else {
                        Text(account["name"].string).font(.body.weight(.medium))
                    }
                    Text(detail).font(.caption).foregroundStyle(Color("SupportingText"))
                    if account["includeCredit"].bool && !account["creditLimit"].isNull && !balance.isNull {
                        Text("\(store.money(account["creditLimit"].int + balance.int, unit)) credit available")
                            .font(.caption).foregroundStyle(Color("SupportingText"))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !isDetail {
                    Text(amount).monospacedDigit().fontWeight(.medium).layoutPriority(1)
                }
            }
        }.padding(.vertical, 4)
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
                }.disabled(!store.online)
            }
        }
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
            action: save
        ) {
            Section {
                TextField("Account name", text: $item.ledgerString("name"))
                Picker("Type", selection: $item.ledgerString("kind")) {
                    ForEach(["cash", "credit", "asset", "loan"], id: \.self) { key in
                        Label(Ledger.kinds[key] ?? key, systemImage: Ledger.accountSymbols[key] ?? "wallet.bifold").tag(
                            key)
                    }
                }
                LedgerChooser(
                    title: "Currency", selection: $item.ledgerString("currency"), choices: Ledger.currencies,
                    allowEmpty: false
                )
                .disabled(account != nil)
            }
            if bank {
                Label("Balance synced with bank", systemImage: "building.columns")
                    .foregroundStyle(Color("SupportingText"))
            } else {
                Section {
                    LedgerField("Opening balance", $opening, hint: "0", keyboard: .numbersAndPunctuation)
                    DatePicker(
                        "Opening date", selection: $item.ledgerDate("date", fallback: store.today),
                        displayedComponents: .date)
                } footer: {
                    Text("Enter the balance before the first transaction. Use a minus sign for debt.")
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
            throw BudgetFailure("Move upcoming scheduled payments to another account first.")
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
            action: {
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
                Text(
                    "Budget records any difference as a balance adjustment. Pending transactions stay out of the total."
                )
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
                Text("Resolve the account’s linked records first, or archive the account to keep its history.")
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
