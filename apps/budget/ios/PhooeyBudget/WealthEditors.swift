import SwiftUI

private func numericText(_ text: String) -> String {
    text.ledgerTrim.replacingOccurrences(of: Locale.current.decimalSeparator ?? ".", with: ".")
}

private func positiveQuantity(_ text: String) throws -> JSON {
    var number = numericText(text)
    if number.hasPrefix(".") { number = "0" + number }
    guard number.range(of: #"^[0-9]{1,12}(\.[0-9]{1,10})?$"#, options: .regularExpression) != nil,
        let value = Double(number), value > 0
    else {
        throw BudgetFailure("Enter a positive number with up to 10 decimal places.")
    }
    return .string(number)
}

private func manualPrice(_ asset: JSON, _ day: String, _ amount: Int) -> JSON {
    [
        "kind": "price",
        "value": [
            "assetId": asset["id"], "id": .string(newID()), "source": "manual", "amount": .int(amount),
            "date": .string(day),
        ],
    ]
}

struct WealthAssetEditor: View {
    @Environment(BudgetStore.self) private var store
    let isNew: Bool
    @State private var draft: JSON
    @State private var cost: String
    @State private var quote = ""
    @State private var alert: String
    @State private var months: String
    @State private var rate: String
    private var loan: Bool { draft.assetKind == "loan" }
    private var watch: Bool { draft.assetKind == "watch" }
    private var code: String { draft.assetCurrency }
    private var accounts: [JSON] {
        store.data["accounts"].array.filter {
            $0.assetCurrency == code
                && ((!$0["archived"].bool && !$0["excluded"].bool) || $0["id"] == draft["accountId"])
        }
    }

    init(store: BudgetStore, day: String, kind: String = "holding", asset: JSON? = nil) {
        var value: JSON =
            asset ?? [
                "id": .string(newID()), "name": "", "date": .string(day), "kind": .string(kind),
                "cost": 0, "currency": .string(store.currency), "units": "1",
            ]
        if value["units"].isNull { value["units"] = "1" }
        isNew = asset == nil
        _draft = State(initialValue: value)
        _cost = State(initialValue: moneyText(value["cost"].int, value.assetCurrency))
        _alert = State(initialValue: value["alert"].isNull ? "" : moneyText(value["alert"].int, value.assetCurrency))
        _months = State(initialValue: value["months"].isNull ? "" : String(value["months"].int))
        _rate = State(initialValue: value["annualRate"].isNull ? "" : String(value["annualRate"].double))
    }

    private func action() throws -> JSON {
        var item = draft
        guard !item.planName.ledgerTrim.isEmpty else { throw BudgetFailure("Enter a name.") }
        item["cost"] = watch ? 0 : .int(try planAmount(cost, code, zero: true))
        for key in ["accountId", "symbol", "loanId", "platform", "status"] {
            item.planSet(key, item[key].string.ledgerTrim)
        }
        if item.isHolding {
            item["units"] = try positiveQuantity(item["units"].string)
        } else {
            item.remove("units")
            item.remove("symbol")
        }
        if item.assetKind != "venture" {
            item.remove("platform")
            item.remove("status")
        }
        if watch { item.remove("accountId") }
        if watch || loan { item.remove("loanId") }
        if !loan && !alert.isEmpty {
            item["alert"] = .int(try planAmount(alert, code, zero: true))
        } else {
            item.remove("alert")
        }
        if loan {
            if months.isEmpty {
                item.remove("months")
            } else if let n = Int(months), (1...1200).contains(n) {
                item["months"] = .int(n)
            } else {
                throw BudgetFailure("Enter a term of 1 to 1,200 months.")
            }
            if rate.isEmpty {
                item.remove("annualRate")
            } else if let pct = Double(numericText(rate)), (0...100).contains(pct) {
                item["annualRate"] = .double(pct)
            } else {
                throw BudgetFailure("Enter an annual interest rate between 0% and 100%.")
            }
        }
        let change: JSON = ["kind": "asset", "value": item]
        if isNew && !loan && !quote.isEmpty {
            return [change, manualPrice(item, item.wealthDate, try planAmount(quote, code, zero: true))]
        }
        return change
    }

    var body: some View {
        PlanForm(
            isNew ? (loan ? "Add Debt" : watch ? "Add to Watchlist" : "Add Asset") : "Edit Details", action: action
        ) {
            Section {
                TextField("Name", text: $draft.ledgerString("name"))
                if !loan {
                    Picker("Type", selection: $draft.ledgerString("kind")) {
                        Text("Investment").tag("holding")
                        Text("Property").tag("property")
                        Text("Vehicle").tag("vehicle")
                        Text("Valuable").tag("valuable")
                        Text("Venture").tag("venture")
                        Text("Watchlist").tag("watch")
                    }.disabled(!isNew)
                }
                PlanDate("Start date", $draft.ledgerString("date"))
                LedgerChooser(
                    title: "Currency", selection: $draft.ledgerString("currency"), choices: Ledger.currencies,
                    allowEmpty: false
                )
                .disabled(!isNew)
                .onChange(of: code) { draft.remove("accountId") }
            }
            Section {
                if draft.isHolding {
                    LedgerField("Symbol", $draft.ledgerString("symbol"), hint: "Optional").textInputAutocapitalization(
                        .characters)
                    LedgerField("Units", $draft.ledgerString("units"), keyboard: .decimalPad)
                }
                if !watch { PlanMoney(loan ? "Principal" : "Total cost", $cost, code) }
                if !loan && isNew { PlanMoney(draft.isHolding ? "Opening unit price" : "Opening value", $quote, code) }
                if loan {
                    LedgerField("Term in months", $months, hint: "Optional", keyboard: .numberPad)
                    LedgerField("Annual interest (%)", $rate, hint: "Optional", keyboard: .decimalPad)
                }
            }
            if draft.assetKind == "venture" {
                Section("Venture") {
                    LedgerField("Platform", $draft.ledgerString("platform"))
                    LedgerField("Deal status", $draft.ledgerString("status"))
                }
            }
            if !loan {
                Section {
                    PlanMoney(draft.isHolding ? "Price alert" : "Value alert", $alert, code)
                } footer: {
                    Text("A price from the last seven days can trigger a target alert. Leave blank to turn alerts off.")
                }
            }
            if !watch {
                Section {
                    if !loan {
                        Picker("Financing", selection: $draft.ledgerString("loanId")) {
                            Text("No loan").tag("")
                            ForEach(store.data["assets"].array.filter { $0.assetKind == "loan" }) { loan in
                                Text(loan.planName).tag(loan.id)
                            }
                        }
                    }
                    Picker("Replace balance", selection: $draft.ledgerString("accountId")) {
                        Text("Separate from accounts").tag("")
                        ForEach(accounts) { account in Text(account.planName).tag(account.id) }
                    }
                } footer: {
                    Text(
                        "Link an account if its balance includes this item. From the start date, net worth uses this item in place of the account balance. The ledger stays unchanged."
                    )
                }
            }
        }
    }
}

struct WealthActivityEditor: View {
    @Environment(BudgetStore.self) private var store
    let asset: JSON
    @State private var day: String
    @State private var kind: String
    @State private var amount = ""
    @State private var interest = "0"
    @State private var quantity = ""
    @State private var link = ""
    private var code: String { asset.assetCurrency }
    private var showUnits: Bool { asset.assetKind == "holding" && ["buy", "sale"].contains(kind) }
    private var label: String {
        if kind == "repayment" { return "Record Payment" }
        if kind == "price" { return "Update Price" }
        return "Add Activity"
    }

    init(asset: JSON, day: String, activity: Bool = false) {
        self.asset = asset
        _day = State(initialValue: max(day, asset.wealthDate))
        _kind = State(initialValue: asset.assetKind == "loan" ? "repayment" : activity ? "buy" : "price")
    }

    private func action() throws -> JSON {
        guard day >= asset.wealthDate else {
            throw BudgetFailure("Choose a date on or after \(dayLabel(asset.wealthDate)).")
        }
        let total = try planAmount(amount, code, zero: true)
        if kind == "price" { return manualPrice(asset, day, total) }
        var entry: JSON = ["id": .string(newID()), "kind": .string(kind), "amount": .int(total), "date": .string(day)]
        entry.planSet("transactionId", link)
        if showUnits { entry["units"] = try positiveQuantity(quantity) }
        if kind == "repayment" {
            let fee = try planAmount(interest, code, zero: true)
            guard fee <= total else { throw BudgetFailure("Interest cannot exceed the payment amount.") }
            entry["interest"] = .int(fee)
        }
        var updated = asset
        updated["activity"] = .array(asset["activity"].array + [entry])
        return ["kind": "asset", "value": updated]
    }

    var body: some View {
        PlanForm(label, action: action) {
            Section(asset.planName) {
                if !["loan", "watch"].contains(asset.assetKind) {
                    Picker("Activity", selection: $kind) {
                        Text("Manual price or value").tag("price")
                        ForEach(["buy", "sale", "distribution", "contribution", "expense"], id: \.self) { k in
                            Text(k.capitalized).tag(k)
                        }
                    }.onChange(of: kind) {
                        link = ""
                        quantity = ""
                    }
                }
                if kind != "price" {
                    WealthMatch(
                        asset: asset, repayment: kind == "repayment", selected: $link, day: $day, amount: $amount)
                }
                PlanDate("Date", $day).disabled(!link.isEmpty)
                PlanMoney(kind == "price" ? (asset.isHolding ? "Price per unit" : "Value") : "Amount", $amount, code)
                    .disabled(!link.isEmpty)
                if showUnits { LedgerField("Units", $quantity, keyboard: .decimalPad) }
                if kind == "repayment" {
                    PlanMoney("Interest included", $interest, code)
                    if let total = minorUnits(amount, code), let fee = minorUnits(interest, code),
                        total >= fee && fee >= 0
                    {
                        PlanValue("Principal", total - fee, code)
                    }
                }
            }
            if kind == "price" {
                Text("Manual prices take precedence over imported and provider prices from this date.").foregroundStyle(
                    .secondary)
            }
        }
    }
}

private struct WealthMatch: View {
    @Environment(BudgetStore.self) private var store
    let asset: JSON
    let repayment: Bool
    @Binding var selected: String
    @Binding var day: String
    @Binding var amount: String
    @State private var options: [LedgerOption] = []
    private var code: String { asset.assetCurrency }

    var body: some View {
        LedgerChooser(title: "Ledger entry", selection: $selected, choices: options, empty: "Record separately")
            .task(id: repayment) {
                let used = Set(
                    store.data["assets"].array.flatMap { $0["activity"].array.map { $0["transactionId"].string } })
                options = store.data["transactions"].array.filter { row in
                    guard row.wealthDate >= asset.wealthDate, !row["pending"].bool, !used.contains(row.id),
                        store.account(row["accountId"].string).assetCurrency == code
                    else { return false }
                    return !repayment
                        || (row["type"] == "expense" && row["amount"].int < 0 && row["splits"].array.isEmpty)
                }.sorted { $0.wealthDate > $1.wealthDate }.map { row in
                    let subtitle = [
                        dayLabel(row.wealthDate), store.account(row["accountId"].string).planName,
                        store.money(row["amount"].int, code),
                    ]
                    return LedgerOption(row.id, row["payee"].string, subtitle.joined(separator: " · "))
                }
            }
            .onChange(of: selected) {
                if let row = store.data["transactions"].array.first(where: { $0.id == selected }) {
                    day = row.wealthDate
                    amount = moneyText(abs(row["amount"].int), code)
                }
            }
    }
}

struct ExchangeRateEditor: View {
    @State private var from: String
    @State private var to: String
    @State private var day: String
    @State private var rate = ""

    init(store: BudgetStore, day: String, currency: String? = nil) {
        _to = State(initialValue: store.currency)
        _from = State(initialValue: currency ?? (store.currency == "EUR" ? "USD" : "EUR"))
        _day = State(initialValue: day)
    }

    private func action() throws -> JSON {
        guard from != to else { throw BudgetFailure("Select two different currencies.") }
        return [
            "kind": "rate",
            "value": [
                "id": .string(newID()), "date": .string(day), "source": "manual",
                "from": .string(from), "to": .string(to), "value": try positiveQuantity(rate),
            ],
        ]
    }

    var body: some View {
        PlanForm("Add Exchange Rate", action: action) {
            Section {
                LedgerChooser(title: "From", selection: $from, choices: Ledger.currencies, allowEmpty: false)
                LedgerChooser(title: "To", selection: $to, choices: Ledger.currencies, allowEmpty: false)
                LedgerField("1 \(from) in \(to)", $rate, keyboard: .decimalPad)
                PlanDate("Effective date", $day)
            } footer: {
                Text("A manual rate overrides reference rates from its effective date until you remove it.")
            }
        }
    }
}
