import SwiftUI

struct TransactionEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.verticalSizeClass) private var height
    @ScaledMetric(relativeTo: .largeTitle) private var amountSize: CGFloat = 54
    var entry: JSON? = nil
    var accountID: String = ""
    var prefill: JSON? = nil
    @FocusState private var editingPayee: Bool
    @State private var draft: JSON = [:]
    @State private var kind = "expense"
    @State private var amount = ""
    @State private var received = ""
    @State private var canMatch = false
    @State private var matchRequest: TransferRequest?
    @State private var chosenLeg: JSON?
    @State private var matchRevision: JSON = .null
    @State private var initialFields: JSON = .null
    @State private var originalKind = ""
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
    @State private var showNote = false
    @State private var showTags = false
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
    private var matchingExisting: Bool {
        entry != nil && (chosenLeg != nil || (transfer && originalKind != "transfer"))
    }
    private var fields: JSON {
        [draft, .string(amount), .string(received), .string(original), .string(tags), .string(template),
         .string(refund), .array(parts), .array(payments), .bool(addPayee)]
    }
    private var changedFields: Bool {
        entry != nil && (fields != initialFields || (kind != originalKind && !transfer))
    }
    private var linkSource: JSON {
        if let entry { return entry }
        return ["id": draft["id"], "accountId": draft["accountId"], "date": draft["date"],
                "amount": .int(-max(0, total)), "type": "transfer"]
    }
    private var proposedMatch: TransferRequest {
        TransferRequest(revision: store.data["revision"], source: linkSource, newSource: entry == nil)
    }
    private var onlineOnly: Bool {
        entry != nil || !["income", "expense"].contains(kind) || (kind == "expense" && !payments.isEmpty)
    }
    private func invalidAmount(_ value: String, in unit: String) -> Bool {
        (minorUnits(value, unit) ?? 0) <= 0
    }
    private var valid: Bool {
        guard !account.id.isEmpty, !account["archived"].bool, total > 0 else { return false }
        if let chosenLeg {
            return matchRevision == store.data["revision"] && chosenLeg["accountId"] != account["id"]
                && !changedFields && store.online
        }
        if matchingExisting { return false }
        if transfer && entry == nil {
            return accounts.contains(where: { $0.id == toAccount }) && toAccount != account.id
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
    private var sheetTitle: String {
        if textSize.isAccessibilitySize { return entry == nil ? "Add Entry" : "Edit Entry" }
        return entry == nil ? "Add Transaction" : "Edit Transaction"
    }
    var body: some View {
        ScrollViewReader { proxy in
            editor
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidChangeFrameNotification)) { _ in
                    if height == .compact && editingPayee {
                        proxy.scrollTo("payeeRow", anchor: .center)
                    }
                }
        }
    }

    private var editor: some View {
        LedgerForm(
            title: sheetTitle,
            label: store.online || onlineOnly ? "Save" : "Queue", disabled: !valid,
            onlineOnly: onlineOnly, checkRevision: entry != nil, keyboardDone: !editingPayee, action: save
        ) {
            if accounts.isEmpty {
                Section {
                    Button("Add Account", systemImage: "plus.circle") { addingAccount = true }.disabled(!store.online)
                    if !store.online { Label("Reconnect to add your first account.", systemImage: "wifi.slash") }
                }
            } else if !draft.id.isEmpty {
                basics
                if !newTransfer && !matchingExisting {
                    optionalFields
                    if !transfer { allocationFields }
                    details
                    templates
                    if kind == "expense" && entry == nil && (store.online || !payments.isEmpty) { fundingFields }
                }
                if store.online && !matchingExisting && chosenLeg == nil && (payments.isEmpty || kind != "expense") { scheduled }
            }
        }
        .presentationBackground(Color.budgetCanvas)
        .task(id: [account.id, draft["date"].string, toAccount, kind, draft["occurrence"].string,
                    String(store.data["revision"].int)]) {
            matches = []
            matchError = nil
            guard !account.id.isEmpty, !store.data["bills"].array.isEmpty, !transfer || !toAccount.isEmpty
            else { return }
            do {
                var args = [store.data, draft["accountId"], draft["date"]]
                // The saved occurrence is still occupied until Save. It must
                // remain selectable after a draft unlink or replacement.
                let saved = entry?["occurrence"] ?? .null
                let exception = saved.isNull ? draft["occurrence"] : saved
                if !exception.isNull { args.append(exception) }
                matches = try store.evaluate("paymentMatches", args).array.filter {
                    transfer ? $0["bill"]["toAccountId"].string == toAccount : $0["bill"]["toAccountId"].isNull
                }
            } catch { matchError = error.localizedDescription }
        }
        .sheet(item: $matchRequest) { request in
            TransferPicker(request: request) { row in
                if entry == nil {
                    if total == 0 { amount = moneyText(row["amount"].int, currency) }
                    toAccount = ""
                    received = ""
                } else {
                    kind = "transfer"
                }
                matchRevision = request.revision
                chosenLeg = row
            }
        }
        .onAppear { if draft.id.isEmpty { load(entry ?? prefill ?? .null) } }
        .onChange(of: draft["accountId"].string) { old, new in
            guard !old.isEmpty && old != new else { return }
            chosenLeg = nil
            draft.remove("occurrence")
            if new == toAccount { toAccount = "" }
            if store.account(old)["currency"] != store.account(new)["currency"] {
                refund = ""
                received = ""
            }
        }
        .onChange(of: kind) { old, new in
            if new != "transfer" { chosenLeg = nil }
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
            ? ["expense", "income", "refund"] + (entry == nil || (canMatch && !changedFields) ? ["transfer"] : [])
            : ["expense", "income"] + (["refund", "transfer"].contains(kind) ? [kind] : [])
        return Picker("Type", selection: $kind) {
            ForEach(available, id: \.self) { Text($0.capitalized).tag($0) }
        }
    }

    @ViewBuilder private func amountWarning(_ value: String, in unit: String) -> some View {
        if !value.isEmpty && invalidAmount(value, in: unit) {
            Label("Enter a positive amount in \(unit).", systemImage: "exclamationmark.circle")
                .font(.subheadline).foregroundStyle(Color.budgetNegative)
        }
    }

    @ViewBuilder private var typeSelector: some View {
        if locked || entry?["type"].string == "transfer" {
            Text(kind.capitalized).font(.headline)
        } else if textSize >= .xxLarge {
            typePicker.pickerStyle(.menu).controlSize(.large)
        } else {
            typePicker.pickerStyle(.segmented).controlSize(.large)
                .frame(minHeight: 44)
        }
    }

    private var amountField: some View {
        VStack(spacing: 4) {
            Text(currency)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Color.budgetMuted)
                .accessibilityHidden(true)
            TextField(
                "Amount", text: $amount,
                prompt: Text(moneyText(0, currency)).foregroundColor(Color.budgetMuted)
            )
            .font(.system(size: amountSize, weight: .semibold))
            .monospacedDigit()
            .minimumScaleFactor(0.5)
            .multilineTextAlignment(.center)
            .keyboardType(.decimalPad)
            .foregroundStyle(Color.budgetInk)
            .frame(minHeight: 44)
            .disabled(locked || matchingExisting || chosenLeg != nil)
            .accessibilityLabel("Amount in \(currency)")
            .accessibilityIdentifier("transaction.amount")
            amountWarning(amount, in: currency)
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private var basics: some View {
        if !store.online && !onlineOnly {
            Label("Offline · Saves to the queue", systemImage: "wifi.slash")
                .font(.subheadline).foregroundStyle(Color.budgetMuted)
        }
        Section {
            VStack(spacing: 16) {
                typeSelector
                amountField
            }
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
            .listRowBackground(Color.clear)
        }
        Section {
            if !newTransfer && !matchingExisting { payeeFields.id("payeeRow") }
            LedgerChooser(
                title: transfer ? (linkSource["amount"].int > 0 ? "To" : "From") : "Account", selection: $draft.ledgerString("accountId"),
                choices: accounts.map(\.ledgerOption), empty: "Choose", allowEmpty: false, symbol: "wallet.bifold"
            )
            .disabled(locked || matchingExisting || chosenLeg != nil)
            .accessibilityIdentifier(transfer ? "transaction.from" : "transaction.account")
            if !transfer && parts.isEmpty && refund.isEmpty {
                categoryChooser($draft.ledgerString("categoryId"))
            }
            DatePicker(
                selection: $draft.ledgerDate("date", fallback: store.today), displayedComponents: .date
            ) { LedgerFieldLabel(title: "Date", symbol: "calendar") }
            .frame(minHeight: 44)
            .disabled(locked || matchingExisting)
            if !newTransfer && !matchingExisting {
                LedgerField("Payment", $draft.ledgerString("method"), hint: "Optional", symbol: "creditcard")
                    .accessibilityLabel("Payment method")
                    .accessibilityIdentifier("transaction.method")
                if canAddPayee { Toggle("Save as New Payee", isOn: $addPayee).frame(minHeight: 44) }
            }
        } footer: {
            if !newTransfer && addPayee && canAddPayee {
                Text("Also links past purchases with this name.")
            }
            if locked && !matchingExisting {
                Text(
                    entry?.bankEntry == true
                        ? "Bank amounts, accounts and dates are fixed."
                        : "Shared payments keep their amounts and date.")
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
        .listRowBackground(Color.budgetCard)
        if newTransfer || canMatch {
            matchFields
        }
    }

    @ViewBuilder private var matchFields: some View {
        Section {
            if let chosenLeg {
                TransferLeg(row: chosenLeg, showCurrency: store.account(chosenLeg["accountId"].string)["currency"].string != currency)
                    .accessibilityIdentifier("transaction.counterpart")
                let layout = textSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading))
                    : AnyLayout(HStackLayout())
                layout {
                    Button("Change", systemImage: "arrow.triangle.2.circlepath") { matchRequest = proposedMatch }
                        .frame(minHeight: 44)
                    if !textSize.isAccessibilitySize { Spacer() }
                    Button("Clear", systemImage: "xmark.circle") {
                        self.chosenLeg = nil
                        if let entry { kind = entry.ledgerType }
                    }.frame(minHeight: 44)
                }.buttonStyle(.borderless)
            } else {
                if newTransfer { transferFields }
                if accounts.count > 1 {
                    Button {
                        matchRequest = proposedMatch
                    } label: {
                        Label("Link the other side", systemImage: "link")
                            .font(.body.weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .disabled(changedFields || !store.online || store.busy || (newTransfer &&
                        (!draft["occurrence"].string.isEmpty || (!amount.ledgerTrim.isEmpty && total <= 0))))
                    .accessibilityHint("Choose an existing transaction in another account")
                    .accessibilityIdentifier("transfers.find")
                }
            }
        } footer: {
            if chosenLeg != nil {
                if matchRevision != store.data["revision"] {
                    Text("Transactions changed. Choose again.")
                } else {
                    Text(newTransfer ? "Adds only the withdrawal." : "Keeps both entries out of income and spending.")
                }
            } else if newTransfer && !draft["occurrence"].string.isEmpty {
                Text("Unlink the scheduled payment first.")
            } else if changedFields && canMatch {
                Text("Save changes before linking.")
            }
        }
        .listRowBackground(Color.budgetCard)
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
                empty: "Choose", allowEmpty: false, symbol: "arrow.right.circle"
            )
            .accessibilityIdentifier("transaction.to")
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

    private var payeeFields: some View {
        let stacked = textSize >= .xxLarge
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        return layout {
            LedgerFieldLabel(title: "Payee", symbol: "person").layoutPriority(1)
            HStack(spacing: 0) {
                TextField(
                    "Payee", text: $draft.ledgerString("payee"),
                    prompt: Text("Required").foregroundColor(Color.budgetMuted), axis: stacked ? .vertical : .horizontal
                )
                .lineLimit(stacked ? 4 : 1)
                .focused($editingPayee)
                .submitLabel(.done)
                .multilineTextAlignment(stacked ? .leading : .trailing)
                .autocorrectionDisabled()
                .frame(minHeight: 44)
                .accessibilityLabel("Payee, required")
                .accessibilityIdentifier("transaction.payee")
                if !store.data["payees"].array.isEmpty || !store.data["transactions"].array.isEmpty {
                    Button {
                        payeeSearch = ""
                        pickingPayee = true
                    } label: {
                        Label("Choose Payee", systemImage: "person.crop.circle")
                            .labelStyle(.iconOnly)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }.buttonStyle(.borderless)
                }
            }
        }
        .sheet(isPresented: $pickingPayee) { payeePicker }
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
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.accessibilityAddTraits(included ? .isSelected : [])
                }
                .scrollContentBackground(.hidden)
                .background(Color.budgetCanvas)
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
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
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

    private func shortcut(
        _ title: String, symbol: String, expanded: Bool = false, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: expanded ? "chevron.up" : symbol).accessibilityHidden(true)
                Text(title)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Color.budgetCard, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var shortcuts: some View {
        shortcut("Note", symbol: "note.text", expanded: showNote) { showNote.toggle() }
            .accessibilityValue(showNote ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("transaction.noteToggle")
        shortcut("Tags", symbol: "tag", expanded: showTags) { showTags.toggle() }
            .accessibilityValue(showTags ? "Expanded" : "Collapsed")
            .accessibilityIdentifier("transaction.tagsToggle")
        if !transfer && refund.isEmpty && parts.isEmpty {
            shortcut("Split", symbol: "arrow.triangle.branch") {
                var first: JSON = ["id": .string(newID())]
                if !draft["categoryId"].isNull { first["categoryId"] = draft["categoryId"] }
                parts = [first, ["id": .string(newID())]]
            }
            .accessibilityLabel("Split by Category")
            .accessibilityIdentifier("transaction.split")
        }
    }

    @ViewBuilder private var optionalFields: some View {
        Section {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { shortcuts }.fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 8) { shortcuts }
            }
            .frame(maxWidth: .infinity, alignment: .center)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
        if showNote || showTags {
            Section {
                if showNote {
                    TextField("Note", text: $draft.ledgerString("note"), axis: .vertical)
                        .lineLimit(1...5)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("transaction.note")
                }
                if showTags { tagFields }
            }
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
        if refund.isEmpty && !parts.isEmpty {
            ForEach($parts) { $part in
                let number = (parts.firstIndex { $0.id == part.id } ?? 0) + 1
                Section("Split \(number)") {
                    categoryChooser($part.ledgerString("categoryId"), identifier: "transaction.splitCategory.\(number)")
                    LedgerField("Amount", $part.ledgerString("input"), hint: currency, keyboard: .decimalPad)
                        .accessibilityIdentifier("transaction.splitAmount.\(number)")
                    amountWarning(part["input"].string, in: currency)
                    LedgerField("Tags", $part.ledgerString("tagText"))
                    TextField("Note", text: $part.ledgerString("note"))
                    if total > sum(parts) {
                        Button("Use Remainder") {
                            part["input"] = .string(
                                moneyText(total - sum(parts.filter { $0.id != part.id }), currency))
                        }
                        .accessibilityIdentifier("transaction.remainder.\(number)")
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
                        .foregroundStyle(Color.budgetNegative)
                } else {
                    LabeledContent("Left to split", value: store.money(remaining, currency))
                }
                Button("Add Split", systemImage: "plus.circle") { parts.append(["id": .string(newID())]) }
                    .disabled(parts.count >= 30)
            }
        }
    }

    private func categoryChooser(
        _ binding: Binding<String>, identifier: String = "transaction.category"
    ) -> some View {
        LedgerChooser(
            title: "Category", selection: binding, choices: categoryOptions, empty: "Uncategorized", symbol: "tag",
            create: store.online
                ? { name in
                    let id = newID()
                    categories.append(["id": .string(id), "name": .string(name)])
                    binding.wrappedValue = id
                } : nil)
            .accessibilityIdentifier(identifier)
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
                    .foregroundStyle(Color.budgetNegative)
                }
            }
        }
    }

    private var details: some View {
        Section {
            Toggle("Pending", isOn: $draft.ledgerBool("pending")).disabled(locked)
                .frame(minHeight: 44)
            DisclosureGroup("More Details", isExpanded: $expanded) {
                Toggle("Exclude from the Budget", isOn: $draft.ledgerBool("excluded"))
                LedgerField("Group", $draft.ledgerString("groupId"))
                LedgerField("Time", $draft.ledgerString("time"), hint: "HH:mm", keyboard: .numbersAndPunctuation)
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
            if !matches.isEmpty || !draft["occurrence"].string.isEmpty || matchError != nil {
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
        chosenLeg = nil
        kind = seed.isNull ? "expense" : seed.ledgerType
        originalKind = kind
        if let entry, store.canEdit, store.online {
            canMatch = (try? store.evaluate("canLinkTransfer", [store.data, entry["id"]]).bool) == true
        }
        draft = value
        amount = value["amount"].isNull ? "" : moneyText(abs(value["amount"].int), currency)
        tags = value["tags"].ledgerText
        expanded = preferenceValue(store, "fields") == "show"
        showNote = expanded || !value["note"].string.isEmpty
        showTags = expanded || !tags.isEmpty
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
        initialFields = fields
    }

    private func save() async throws {
        if let chosenLeg {
            guard valid else { throw BudgetFailure("Choose a match again.") }
            try await store.link(proposedMatch, to: chosenLeg)
            return
        }
        guard !matchingExisting else { throw BudgetFailure("Choose the other side.") }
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
