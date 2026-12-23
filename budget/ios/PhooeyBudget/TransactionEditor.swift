import SwiftUI

struct TransactionEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    var entry: JSON? = nil
    var accountID: String = ""
    var prefill: JSON? = nil
    @State private var draft: JSON = [:]
    @State private var kind = "expense"
    @State private var amount = ""
    @State private var received = ""
    @State private var original = ""
    @State private var tags = ""
    @State private var template = ""
    @State private var toAccount = ""
    @State private var parts = [JSON]()
    @State private var payments = [JSON]()
    @State private var refund = ""
    @State private var categories = [JSON]()
    @State private var addPayee = false
    @State private var expanded = false
    @State private var matches = [JSON]()
    @State private var matchError: String?
    @State private var addingAccount = false
    @State private var loadTemplate = ""
    @State private var pickingPayee = false
    @State private var tagPicker = false
    @State private var payeeSearch = ""
    private var accounts: [JSON] { store.data["accounts"].array.filter { !$0["archived"].bool } }
    private var account: JSON { store.account(draft["accountId"].string) }
    private var currency: String { account.id.isEmpty ? store.currency : account["currency"].string }
    private var otherUnit: String { store.account(toAccount)["currency"].string }
    private var cross: Bool { !otherUnit.isEmpty && otherUnit != currency }
    private var transfer: Bool { kind == "transfer" }
    private var locked: Bool { entry?.bankEntry == true || !(entry?["paymentId"].string ?? "").isEmpty }
    private var categoryOptions: [LedgerOption] {
        Ledger.categories(store.data["categories"].array + categories, date: draft["date"].string)
    }
    private var total: Int { minorUnits(amount, currency) ?? 0 }
    private func sum(_ rows: [JSON]) -> Int {
        rows.reduce(0) { $0 + (minorUnits($1["input"].string, currency) ?? 0) }
    }
    private var newTransfer: Bool { transfer && entry == nil }
    private var onlineOnly: Bool {
        entry != nil || !["income", "expense"].contains(kind) || (kind == "expense" && !payments.isEmpty)
    }
    private func invalidAmount(_ value: String, in unit: String) -> Bool {
        (minorUnits(value, unit) ?? 0) <= 0
    }
    private var valid: Bool {
        guard !account.id.isEmpty, !account["archived"].bool, total > 0 else { return false }
        if transfer && entry == nil {
            return !toAccount.isEmpty && toAccount != account.id
                && (!cross || (minorUnits(received, otherUnit) ?? 0) > 0)
        }
        guard !draft["payee"].string.ledgerTrim.isEmpty else { return false }
        if !parts.isEmpty {
            guard sum(parts) == total,
                !parts.contains(where: {
                    $0["categoryId"].string.isEmpty || invalidAmount($0["input"].string, in: currency)
                })
            else { return false }
        }
        if kind == "expense" && !payments.isEmpty {
            guard sum(payments) < total, !payments.contains(where: { invalidAmount($0["input"].string, in: currency) })
            else { return false }
        }
        return true
    }
    var body: some View {
        LedgerForm(
            title: entry == nil ? "Add Transaction" : "Edit Transaction",
            label: store.online || onlineOnly ? "Save" : "Queue", disabled: !valid,
            onlineOnly: onlineOnly, checkRevision: entry != nil, action: save
        ) {
            if accounts.isEmpty {
                Section {
                    Button("Add Account", systemImage: "plus.circle") { addingAccount = true }.disabled(!store.online)
                    if !store.online { Label("Reconnect to add your first account.", systemImage: "wifi.slash") }
                }
            } else if !draft.id.isEmpty {
                basics
                if !newTransfer {
                    if !transfer { allocationFields }
                    templates
                    if kind == "expense" && entry == nil && (store.online || !payments.isEmpty) { fundingFields }
                    details
                }
                if store.online && (payments.isEmpty || kind != "expense") { scheduled }
            }
        }
        .onAppear { if draft.id.isEmpty { load(entry ?? prefill ?? .null) } }
        .onChange(of: draft["accountId"].string) { old, new in
            guard !old.isEmpty && old != new else { return }
            draft.remove("occurrence")
            if new == toAccount { toAccount = "" }
            if store.account(old)["currency"] != store.account(new)["currency"] { refund = "" }
        }
        .onChange(of: kind) { old, new in
            if new != "refund" { refund = "" }
            if (old == "transfer") != (new == "transfer") && entry == nil { draft.remove("occurrence") }
        }
        .onChange(of: toAccount) { old, new in
            if old != new {
                received = ""
                draft.remove("occurrence")
            }
        }
        .sheet(
            isPresented: $addingAccount,
            onDismiss: {
                if account.id.isEmpty { draft["accountId"] = accounts.first?["id"] ?? .null }
            }
        ) { AccountEditor() }
    }

    private var typePicker: some View {
        let available =
            store.online
            ? ["expense", "income", "refund"] + (entry == nil ? ["transfer"] : [])
            : ["expense", "income"] + (["refund", "transfer"].contains(kind) ? [kind] : [])
        return Picker("Type", selection: $kind) {
            ForEach(available, id: \.self) { Text($0.capitalized).tag($0) }
        }
    }

    @ViewBuilder private func amountWarning(_ value: String, in unit: String) -> some View {
        if !value.isEmpty && invalidAmount(value, in: unit) {
            Label("Enter a positive amount in \(unit).", systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(Color("OverBudget"))
        }
    }

    @ViewBuilder private var basics: some View {
        if !store.online && !onlineOnly {
            Label("Offline · Saves to the queue", systemImage: "wifi.slash")
                .font(.subheadline).foregroundStyle(Color("SupportingText"))
        }
        Section {
            if !locked && entry?["type"].string != "transfer" {
                if textSize.isAccessibilitySize {
                    typePicker.pickerStyle(.menu)
                } else {
                    ViewThatFits(in: .horizontal) {
                        typePicker.pickerStyle(.segmented).fixedSize(horizontal: true, vertical: false)
                        typePicker.pickerStyle(.menu)
                    }.frame(maxWidth: .infinity)
                }
            } else {
                Text(kind.capitalized).font(.headline)
            }
            let layout =
                textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline))
            layout {
                Text(currency).font(.headline).foregroundStyle(Color("SupportingText")).accessibilityHidden(true)
                TextField(
                    "Amount", text: $amount,
                    prompt: Text(moneyText(0, currency)).foregroundColor(Color("SupportingText"))
                )
                .font(.system(.largeTitle, design: .rounded, weight: .semibold))
                .monospacedDigit().keyboardType(.decimalPad)
                .multilineTextAlignment(textSize.isAccessibilitySize ? .leading : .trailing)
                .frame(minHeight: 44).disabled(locked)
                .accessibilityLabel("Amount in \(currency)")
                .accessibilityIdentifier("transaction.amount")
            }
            amountWarning(amount, in: currency)
            if !newTransfer { payeeFields }
        } footer: {
            if !newTransfer && addPayee && canAddPayee {
                Text("Saving the payee also links earlier purchases with this name.")
            }
        }
        Section {
            LedgerChooser(
                title: transfer ? "From" : "Account", selection: $draft.ledgerString("accountId"),
                choices: accounts.map(\.ledgerOption), empty: "Choose", allowEmpty: false
            )
            .disabled(locked)
            if newTransfer { transferFields }
            DatePicker("Date", selection: $draft.ledgerDate("date", fallback: store.today), displayedComponents: .date)
                .disabled(locked)
        } footer: {
            if locked {
                Text(
                    entry?.bankEntry == true
                        ? "The bank supplies the account, amount and date."
                        : "The payment uses multiple accounts. Its amounts and date stay together.")
            }
            if newTransfer {
                Text("Transfers update both accounts and stay out of spending and income.")
            }
        }
    }

    @ViewBuilder private var templates: some View {
        if entry == nil && !store.data["templates"].array.isEmpty && !transfer {
            Section {
                Menu("Use Template", systemImage: "doc.on.doc") {
                    ForEach(store.data["templates"].array) { t in
                        Button(t["name"].string) { loadTemplate = t.id }
                    }
                }
                .confirmationDialog(
                    "Replace this draft with the template?",
                    isPresented: Binding(
                        get: { !loadTemplate.isEmpty },
                        set: {
                            if !$0 { loadTemplate = "" }
                        })
                ) {
                    Button("Use Template") {
                        if let t = store.data["templates"].array.first(where: { $0.id == loadTemplate }) {
                            load(t["entry"])
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private var transferFields: some View {
        if accounts.count < 2 {
            Button("Add Account", systemImage: "plus.circle") { addingAccount = true }.disabled(!store.online)
        } else {
            LedgerChooser(
                title: "To", selection: $toAccount,
                choices: accounts.filter { $0.id != account.id }.map(\.ledgerOption),
                empty: "Choose", allowEmpty: false)
            if cross {
                LedgerField("Received (\(otherUnit))", $received, hint: moneyText(0, otherUnit), keyboard: .decimalPad)
                amountWarning(received, in: otherUnit)
            }
        }
    }

    private var canAddPayee: Bool {
        let name = draft["payee"].string.ledgerTrim
        return store.online && !transfer && !name.isEmpty
            && !store.data["payees"].array.contains { $0["name"].string.lowercased() == name.lowercased() }
    }

    @ViewBuilder private var payeeFields: some View {
        HStack {
            TextField(
                "Payee", text: $draft.ledgerString("payee"),
                prompt: Text("Payee").foregroundColor(Color("SupportingText"))
            )
            .autocorrectionDisabled().accessibilityIdentifier("transaction.payee")
            if !store.data["payees"].array.isEmpty || !store.data["transactions"].array.isEmpty {
                Button {
                    payeeSearch = ""
                    pickingPayee = true
                } label: {
                    Label("Choose Payee", systemImage: "person.crop.circle").labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                }.buttonStyle(.borderless)
            }
        }
        .sheet(isPresented: $pickingPayee) { payeePicker }
        if canAddPayee { Toggle("Save as New Payee", isOn: $addPayee) }
    }

    private var tagFields: some View {
        HStack {
            LedgerField("Tags", $tags, hint: "Separate with commas")
            if !store.data["tags"].array.isEmpty {
                Button {
                    tagPicker = true
                } label: {
                    Label("Choose Tags", systemImage: "tag").labelStyle(.iconOnly).frame(
                        minWidth: 44, minHeight: 44)
                }.buttonStyle(.borderless)
            }
        }
        .sheet(isPresented: $tagPicker) {
            NavigationStack {
                List(store.data["tags"].array) { tag in
                    let name = tag["name"].string
                    let included = Ledger.splitTags(tags).contains { $0.lowercased() == name.lowercased() }
                    Button {
                        var values = Ledger.splitTags(tags)
                        if included {
                            values.removeAll { $0.lowercased() == name.lowercased() }
                        } else {
                            values.append(name)
                        }
                        tags = values.joined(separator: ", ")
                    } label: {
                        HStack {
                            Text(name).foregroundStyle(.primary)
                            Spacer()
                            if included { Image(systemName: "checkmark") }
                        }.frame(minHeight: 40).contentShape(Rectangle())
                    }.accessibilityAddTraits(included ? .isSelected : [])
                }
                .navigationTitle("Tags").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { tagPicker = false } } }
            }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
        }
    }
    private var payeePicker: some View {
        NavigationStack {
            let names = payeeNames
            List {
                if payeeSearch.ledgerTrim.isEmpty {
                    let recent = names.filter { $0.recent }.prefix(8).map(\.name)
                    let others = names.map(\.name).filter { !recent.contains($0) }.sorted()
                    if !recent.isEmpty {
                        Section("Recent") { ForEach(recent, id: \.self) { name in choosePayee(name) } }
                    }
                    if !others.isEmpty {
                        Section("Payees") { ForEach(others, id: \.self) { name in choosePayee(name) } }
                    }
                } else {
                    ForEach(names.map(\.name).sorted(), id: \.self) { name in choosePayee(name) }
                }
            }
            .overlay {
                if names.isEmpty && !payeeSearch.ledgerTrim.isEmpty { ContentUnavailableView.search(text: payeeSearch) }
            }
            .navigationTitle("Payee")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $payeeSearch, placement: .navigationBarDrawer(displayMode: .always))
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { pickingPayee = false } } }
        }
    }
    private func choosePayee(_ name: String) -> some View {
        Button(name) {
            draft["payee"] = .string(name)
            addPayee = false
            pickingPayee = false
        }.foregroundStyle(.primary)
    }
    private var payeeNames: [(name: String, recent: Bool)] {
        let names = store.data["payees"].array.map { $0["name"].string }
        let recent = store.data["transactions"].array.suffix(100).reversed().compactMap {
            $0["type"].string == "transfer" ? nil : $0["payee"].string
        }
        var seen = Set<String>()
        let search = payeeSearch.ledgerTrim
        return (recent + names).enumerated().compactMap { index, name in
            guard !name.ledgerTrim.isEmpty, search.isEmpty || name.localizedCaseInsensitiveContains(search),
                seen.insert(name).inserted
            else { return nil }
            return (name, index < recent.count)
        }
    }

    @ViewBuilder private var allocationFields: some View {
        if kind == "refund" {
            Section {
                LedgerChooser(
                    title: "Original purchase", selection: $refund, choices: refundChoices.map(\.option),
                    empty: "Unlinked"
                )
                .onChange(of: refund) { _, key in
                    guard let choice = refundChoices.first(where: { $0.option.id == key }) else { return }
                    if amount.isEmpty { amount = moneyText(choice.left, currency) }
                    if draft["payee"].string.isEmpty { draft["payee"] = choice.row["payee"] }
                    draft["categoryId"] = choice.part["categoryId"]
                    if draft["categoryId"].isNull { draft.remove("categoryId") }
                    parts = []
                }
            }
        }
        if refund.isEmpty {
            if parts.isEmpty {
                Section {
                    categoryChooser($draft.ledgerString("categoryId"))
                    Button("Split by Category", systemImage: "arrow.triangle.branch") {
                        var first: JSON = ["id": .string(newID())]
                        if !draft["categoryId"].isNull { first["categoryId"] = draft["categoryId"] }
                        parts = [first, ["id": .string(newID())]]
                    }
                }
            } else {
                ForEach($parts) { $part in
                    Section("Split") {
                        categoryChooser($part.ledgerString("categoryId"))
                        LedgerField("Amount", $part.ledgerString("input"), hint: currency, keyboard: .decimalPad)
                        amountWarning(part["input"].string, in: currency)
                        LedgerField("Tags", $part.ledgerString("tagText"))
                        TextField("Note", text: $part.ledgerString("note"))
                        if total > sum(parts) {
                            Button("Use Remainder") {
                                part["input"] = .string(
                                    moneyText(total - sum(parts.filter { $0.id != part.id }), currency))
                            }
                        }
                        Button("Remove Split", role: .destructive) {
                            let removedID = part.id
                            parts.removeAll { $0.id == removedID }
                            if parts.count == 1 {
                                draft["categoryId"] = parts[0]["categoryId"]
                                parts = []
                            }
                        }
                    }
                }
                Section {
                    let remaining = total - sum(parts)
                    if remaining < 0 {
                        Label("Over by \(store.money(-remaining, currency))", systemImage: "exclamationmark.circle")
                            .foregroundStyle(Color("OverBudget"))
                    } else {
                        LabeledContent("Left to split", value: store.money(remaining, currency))
                    }
                    Button("Add Split", systemImage: "plus.circle") { parts.append(["id": .string(newID())]) }
                        .disabled(parts.count >= 30)
                }
            }
        }
    }

    private func categoryChooser(_ binding: Binding<String>) -> some View {
        LedgerChooser(
            title: "Category", selection: binding, choices: categoryOptions, empty: "Uncategorized",
            create: store.online
                ? { name in
                    let id = newID()
                    categories.append(["id": .string(id), "name": .string(name)])
                    binding.wrappedValue = id
                } : nil)
    }

    @ViewBuilder private var fundingFields: some View {
        let available = accounts.filter { $0["currency"].string == currency && $0.id != account.id }
        if !available.isEmpty || !payments.isEmpty {
            Section {
                if !payments.isEmpty {
                    LabeledContent(account["name"].string, value: store.money(total - sum(payments), currency))
                }
                ForEach($payments) { $leg in
                    LedgerChooser(
                        title: "Also paid from", selection: $leg.ledgerString("accountId"),
                        choices: available.map(\.ledgerOption), empty: "Choose", allowEmpty: false)
                    LedgerField("Contribution", $leg.ledgerString("input"), hint: currency, keyboard: .decimalPad)
                    amountWarning(leg["input"].string, in: currency)
                    Button("Remove Contribution", role: .destructive) {
                        let removedID = leg.id
                        payments.removeAll { $0.id == removedID }
                    }
                }
                Button("Pay from Another Account", systemImage: "creditcard.and.123") {
                    let used = Set(payments.map { $0["accountId"].string })
                    guard let item = available.first(where: { !used.contains($0.id) }) else { return }
                    payments.append(["id": .string(newID()), "accountId": .string(item.id)])
                }.disabled(payments.count >= min(11, available.count))
            } footer: {
                if !payments.isEmpty && sum(payments) >= total {
                    Label(
                        "Leave a positive amount for \(account["name"].string).", systemImage: "exclamationmark.circle"
                    )
                    .foregroundStyle(Color("OverBudget"))
                }
            }
        }
    }

    private var details: some View {
        Section {
            TextField("Note", text: $draft.ledgerString("note"), axis: .vertical).lineLimit(1...5)
            tagFields
            Toggle("Pending", isOn: $draft.ledgerBool("pending")).disabled(locked)
            DisclosureGroup("More Details", isExpanded: $expanded) {
                Toggle("Exclude from the Budget", isOn: $draft.ledgerBool("excluded"))
                LedgerField("Group", $draft.ledgerString("groupId"))
                LedgerField("Time", $draft.ledgerString("time"), hint: "HH:mm", keyboard: .numbersAndPunctuation)
                LedgerField("Method", $draft.ledgerString("method"))
                LedgerField("Location", $draft.ledgerString("location"))
                LedgerField("Reference", $draft.ledgerString("reference"))
                LedgerField("Link", $draft.ledgerString("url"), hint: "https://", keyboard: .URL)
                LedgerChooser(
                    title: "Original currency", selection: $draft.ledgerString("originalCurrency"),
                    choices: Ledger.currencies)
                if !draft["originalCurrency"].string.isEmpty {
                    LedgerField(
                        "Original amount", $original, hint: draft["originalCurrency"].string, keyboard: .decimalPad)
                    amountWarning(original, in: draft["originalCurrency"].string)
                }
                if store.online && !transfer && refund.isEmpty && (payments.isEmpty || kind != "expense") {
                    LedgerField("Save as template", $template, hint: "Template name")
                }
            }
        }
    }

    private var scheduled: some View {
        Group {
            if !store.data["bills"].array.isEmpty || !draft["occurrence"].isNull {
                Section {
                    if let matchError { Text(matchError).foregroundStyle(.secondary) }
                    LedgerChooser(
                        title: "Scheduled payment", selection: $draft.ledgerString("occurrence"),
                        choices: matches.map {
                            LedgerOption(
                                $0["occurrence"].string, $0["bill"]["name"].string, dayLabel($0["date"].string))
                        },
                        empty: "Unlinked")
                }
            }
        }.task(id: [account.id, draft["date"].string, toAccount, kind]) {
            guard !account.id.isEmpty && !store.data["bills"].array.isEmpty else { return }
            do {
                var args = [store.data, draft["accountId"], draft["date"]]
                if !draft["occurrence"].isNull { args.append(draft["occurrence"]) }
                matches = try store.evaluate("paymentMatches", args).array.filter {
                    transfer ? $0["bill"]["toAccountId"].string == toAccount : $0["bill"]["toAccountId"].isNull
                }
                matchError = nil
            } catch { matchError = error.localizedDescription }
        }
    }

    private struct Refund {
        let row: JSON, part: JSON, index: Int?, left: Int, option: LedgerOption
    }
    private var refundChoices: [Refund] {
        let rows = store.data["transactions"].array
        let eligible = Set(accounts.filter { $0["currency"].string == currency }.map(\.id))
        var refunds: [String: Int] = [:]
        for r in rows where !r["refundOf"].isNull && r.id != draft.id {
            let key = r["refundOf"].string + ":" + (r["refundSplit"].isNull ? "" : String(r["refundSplit"].int))
            refunds[key, default: 0] += r["amount"].int
        }
        var options = [Refund]()
        for r in rows
        where r.id != draft.id && r.ledgerType == "expense" && r["amount"].int < 0
            && eligible.contains(r["accountId"].string)
        {
            let splits = r["splits"].array
            for (i, part) in (splits.isEmpty ? [r] : splits).enumerated() {
                let key = r.id + ":" + (splits.isEmpty ? "" : String(i))
                let left = abs(part["amount"].int) - refunds[key, default: 0]
                guard left > 0 else { continue }
                let label = [
                    dayLabel(r["date"].string), store.category(part["categoryId"].string)["name"].string,
                    store.money(left, currency),
                ]
                .filter { !$0.isEmpty }.joined(separator: " · ")
                options.append(
                    Refund(
                        row: r, part: part, index: splits.isEmpty ? nil : i, left: left,
                        option: LedgerOption(key, r["payee"].string, label)))
            }
        }
        return options.sorted { $0.row["date"].string > $1.row["date"].string }
    }

    private func load(_ seed: JSON) {
        let preferred = accountID.isEmpty ? preferenceValue(store, "account") : accountID
        let account = accounts.first(where: { $0.id == preferred }) ?? accounts.first ?? .null
        var value: JSON = seed.isNull ? [:] : seed
        if entry == nil {
            value["id"] = .string(newID())
            value["date"] = .string(store.today)
            for key in [
                "refundOf", "refundSplit", "occurrence", "transferId", "transferOrigin", "paymentId", "providerId",
                "source", "edited",
                "review", "ruleId", "ruleFields", "importId", "payeeId", "rawPayee", "dismissed",
            ] { value.remove(key) }
            if value["method"].isNull { value.ledgerSet("method", preferenceValue(store, "payment")) }
        }
        if value["accountId"].isNull { value["accountId"] = .string(account.id) }
        kind = seed.isNull ? "expense" : seed.ledgerType
        draft = value
        amount = value["amount"].isNull ? "" : moneyText(abs(value["amount"].int), currency)
        tags = value["tags"].ledgerText
        expanded = preferenceValue(store, "fields") == "show"
        received = ""
        template = ""
        toAccount = ""
        payments = []
        categories = []
        addPayee = false
        original =
            value["originalAmount"].isNull
            ? "" : moneyText(value["originalAmount"].int, value["originalCurrency"].string)
        if !value["refundOf"].isNull {
            refund =
                value["refundOf"].string + ":" + (value["refundSplit"].isNull ? "" : String(value["refundSplit"].int))
        } else {
            refund = ""
        }
        parts = value["splits"].array.map { p in
            var result = p
            result["id"] = .string(newID())
            result["input"] = .string(moneyText(abs(p["amount"].int), currency))
            result["tagText"] = .string(p["tags"].ledgerText)
            return result
        }
    }

    private func save() async throws {
        let units = try Ledger.amount(amount, currency: currency)
        if transfer && entry == nil {
            var action: JSON = [
                "kind": "transfer", "from": .string(account.id), "to": .string(toAccount),
                "amount": .int(units), "date": draft["date"],
            ]
            if cross { action["toAmount"] = .int(try Ledger.amount(received, currency: otherUnit)) }
            action.ledgerSet("occurrence", draft["occurrence"].string)
            try await store.save(action)
            return
        }
        var value = draft
        let sign = kind == "expense" || (transfer && draft["amount"].int < 0) ? -1 : 1
        value["amount"] = .int(sign * units)
        value["type"] = .string(kind == "refund" ? "expense" : kind)
        value["tags"] = .array(Ledger.splitTags(tags).map(JSON.string))
        for key in ["refundOf", "refundSplit", "originalAmount", "splits"] { value.remove(key) }
        if transfer || !parts.isEmpty || value["categoryId"].isNull { value.remove("categoryId") }
        if !value["originalCurrency"].isNull {
            value["originalAmount"] = .int(try Ledger.amount(original, currency: value["originalCurrency"].string))
        }
        if kind == "refund" && !refund.isEmpty {
            guard let choice = refundChoices.first(where: { $0.option.id == refund }), units <= choice.left else {
                throw BudgetFailure("The refund exceeds the remaining purchase amount. Choose a purchase again.")
            }
            value["refundOf"] = .string(choice.row.id)
            if let index = choice.index { value["refundSplit"] = .int(index) }
        }
        var used = Set([value["categoryId"].string])
        if !parts.isEmpty && !transfer {
            value["splits"] = .array(
                try parts.map { part in
                    used.insert(part["categoryId"].string)
                    let units = try Ledger.amount(part["input"].string, currency: currency)
                    var split: JSON = ["amount": .int(units * sign), "categoryId": part["categoryId"]]
                    split.ledgerSet("note", part["note"].string)
                    let tags = Ledger.splitTags(part["tagText"].string)
                    if !tags.isEmpty { split["tags"] = .array(tags.map(JSON.string)) }
                    return split
                })
        }
        var actions: [JSON] = categories.filter { used.contains($0.id) }.map { ["kind": "category", "value": $0] }
        if addPayee && !transfer
            && !store.data["payees"].array.contains(where: {
                $0["name"].string.lowercased() == value["payee"].string.ledgerTrim.lowercased()
            })
        {
            actions.append(["kind": "payee", "value": ["id": .string(newID()), "name": value["payee"], "aliases": []]])
        }
        if !template.ledgerTrim.isEmpty && refund.isEmpty && !transfer && (payments.isEmpty || kind != "expense") {
            actions.append([
                "kind": "template",
                "value": ["id": .string(newID()), "name": .string(template.ledgerTrim), "entry": value],
            ])
        }
        if kind == "expense" && !payments.isEmpty && entry == nil {
            value.remove("occurrence")
            var legs: [JSON] = [["accountId": .string(account.id), "amount": .int(units - sum(payments))]]
            for leg in payments {
                let amount = try Ledger.amount(leg["input"].string, currency: currency)
                legs.append(["accountId": leg["accountId"], "amount": .int(amount)])
            }
            actions.append(["kind": "fundPayment", "value": value, "payments": .array(legs)])
        } else {
            actions.append(["kind": "transaction", "value": value])
        }
        try await store.save(actions.count == 1 ? actions[0] : .array(actions))
    }
}
