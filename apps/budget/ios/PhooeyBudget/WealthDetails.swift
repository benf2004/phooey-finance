import SwiftUI

private struct DatedValue: View {
    @Environment(BudgetStore.self) private var store
    let item: JSON
    let day: String
    let amount: JSON
    let converted: JSON
    @State private var addingRate = false

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(item.assetCurrency) · \(dayLabel(day))").font(.subheadline).foregroundStyle(.secondary)
                Text(store.wealthMoney(amount, item.assetCurrency)).font(.largeTitle.bold()).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.5)
            }.padding(.vertical, 4)
            if item.assetCurrency != store.currency && item.assetKind != "watch" && !amount.isNull {
                if !converted.isNull {
                    PlanValue("Household value", converted.int)
                } else if store.canEdit {
                    Button("Add \(item.assetCurrency) Exchange Rate") { addingRate = true }
                        .sheet(isPresented: $addingRate) {
                            ExchangeRateEditor(store: store, day: day, currency: item.assetCurrency)
                        }
                } else {
                    Text("Exchange rate unavailable").foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct WealthAccountDetail: View {
    @Environment(BudgetStore.self) private var store
    let id: String
    let day: String
    @State private var row: JSON = .null
    @State private var editing = false
    private var account: JSON { store.account(id) }
    private var prior: JSON { row["reconstructedFrom"] }
    private var observation: JSON {
        store.data["observations"].array.filter { $0["accountId"].string == id && $0.wealthDate <= day }
            .max { $0.wealthDate < $1.wealthDate } ?? account
    }
    private var recent: [JSON] {
        store.data["transactions"].array.filter {
            $0["accountId"].string == id && $0.wealthDate <= day && !$0["pending"].bool
        }.sorted { $0.wealthDate > $1.wealthDate }
    }

    var body: some View {
        List {
            DatedValue(item: account, day: day, amount: row["value"], converted: row["amount"])
            Section {
                let source = prior.isNull ? observation : prior
                let opening = prior.isNull ? source == account : prior["opening"].bool
                LabeledContent(opening ? "Opening date" : "Balance recorded", value: dayLabel(source.wealthDate))
                PlanValue("Balance on record", source["balance"].int, account.assetCurrency)
                if store.canEdit { Button("Edit Account") { editing = true } }
            } footer: {
                if prior.isNull {
                    Text("The balance above includes posted transactions through \(dayLabel(day)).")
                } else {
                    Text("Estimated by working backward from this balance using posted transactions.")
                }
            }
            Section("Posted Transactions") {
                ForEach(recent) { row in
                    NavigationLink {
                        TransactionDetail(entry: row)
                    } label: {
                        TransactionRow(entry: row)
                    }
                }
            }
        }
        .navigationTitle(account.planName)
        .sheet(isPresented: $editing) { AccountEditor(account: account) }
        .task(id: store.data["revision"]) {
            do {
                let snapshot = try store.evaluate("datedWealth", [store.data, .string(day)])
                row = snapshot["rows"].array.first { $0["account"].id == id } ?? .null
            } catch { store.error = error.localizedDescription }
        }
    }
}

struct WealthAssetDetail: View {
    @Environment(BudgetStore.self) private var store
    let id: String
    let day: String
    @State private var editor: Editor?
    @State private var value: JSON = .null
    @State private var converted: JSON = .null
    @State private var change: JSON = .null
    @State private var errorMessage: String?
    private enum Editor: String, Identifiable {
        case price, activity, asset
        var id: Self { self }
    }
    private var assets: [JSON] { store.data["assets"].array }
    private var item: JSON { assets.first { $0.id == id } ?? .null }
    private var loan: Bool { item.assetKind == "loan" }
    private var watch: Bool { item.assetKind == "watch" }
    private var code: String { item.assetCurrency }
    private var prices: [JSON] {
        store.data["prices"].array.filter { $0["assetId"].string == id }.sorted { $0.wealthDate > $1.wealthDate }
    }

    private func reload() {
        do {
            guard !item.isNull else { return }
            value = try store.quote(item, on: day)
            if !watch {
                let period = try store.evaluate("periodAt", [store.data, .string(day)])
                let opening = shifted(period["start"].string, by: -1)
                change = try store.evaluate(
                    "valueChange", [store.data, item, .string(opening), .string(day), .string(store.currency)])
                if code != store.currency {
                    let snapshot = try store.evaluate("datedWealth", [store.data, .string(day)])
                    converted = snapshot["rows"].array.first { $0["asset"].id == id }?["amount"] ?? .null
                }
            }
            errorMessage = nil
        } catch { errorMessage = error.localizedDescription }
    }

    var body: some View {
        List {
            if !item.isNull {
                if let errorMessage { Text(errorMessage).foregroundStyle(.secondary) }
                DatedValue(item: item, day: day, amount: value["value"], converted: converted)
                if store.canEdit {
                    Section {
                        Button {
                            editor = .price
                        } label: {
                            Label(loan ? "Record Payment" : "Update Price", systemImage: loan ? "banknote" : "tag")
                        }
                        if !loan && !watch {
                            Button {
                                editor = .activity
                            } label: {
                                Label("Add Activity", systemImage: "plus.circle")
                            }
                        }
                        Button {
                            editor = .asset
                        } label: {
                            Label("Edit Details", systemImage: "pencil")
                        }
                    }
                }
                details
                if !change.isNull {
                    Section("Change This Period · \(store.currency)") {
                        if loan {
                            PlanValue("Debt", change["debt"].int)
                        } else {
                            PlanValue("Cost basis", change["capital"].int)
                            PlanValue("Market", change["market"].int)
                        }
                        PlanValue("Exchange rate", change["fx"].int)
                        PlanValue("Total", change["change"].int).fontWeight(.semibold)
                    }
                }
                if !watch { ActivityHistory(asset: item, day: day) }
                if !loan { priceHistory }
                if store.canEdit {
                    Section {
                        PlanCommand(
                            "Remove \(item.planName)", "trash",
                            ["kind": "removeValue", "collection": "assets", "id": item["id"]],
                            message:
                                "This removes all activity and valuation history for \(item.planName). Ledger transactions stay in place.",
                            destructive: true, close: true)
                    }
                }
            }
        }
        .navigationTitle(item.planName)
        .task(id: store.data["revision"]) { reload() }
        .sheet(item: $editor) { route in
            switch route {
            case .asset: WealthAssetEditor(store: store, day: day, asset: item)
            case .price, .activity: WealthActivityEditor(asset: item, day: day, activity: route == .activity)
            }
        }
    }

    private var details: some View {
        Section(loan ? "Loan" : "Valuation") {
            if loan {
                PlanValue("Principal remaining", value["basis"].int, code)
                if item["months"].int > 0 {
                    let args: [JSON] = [
                        item["cost"], item["annualRate"].isNull ? 0 : item["annualRate"], item["months"],
                    ]
                    if let payment = try? store.evaluate("repayment", args) {
                        PlanValue("Monthly payment", payment.int, code)
                    }
                    NavigationLink("Original Repayment Schedule") { RepaymentSchedule(loan: item) }
                }
            } else {
                if !item["symbol"].string.isEmpty { LabeledContent("Symbol", value: item["symbol"].string) }
                if item.isHolding {
                    LabeledContent(
                        "Units", value: value["units"].double.formatted(.number.precision(.fractionLength(0...10))))
                }
                LabeledContent {
                    Text(store.wealthMoney(value["price"]["amount"], code)).monospacedDigit()
                } label: {
                    Text(item.isHolding ? "Unit price" : "Price")
                    Text(value.quoteDescription(on: day, asset: item))
                }
                if !item["alert"].isNull { PlanValue("Alert threshold", item["alert"].int, code) }
                if !watch {
                    PlanValue("Cost basis", value["basis"].int, code)
                    PlanValue("Contributions", value["contributions"].int, code)
                    PlanValue("Realized", value["realized"].int, code)
                    LabeledContent("Unrealized", value: store.wealthMoney(value["unrealized"], code))
                }
            }
            if !item["accountId"].isNull {
                LabeledContent("Replaces balance", value: store.account(item["accountId"].string).planName)
            }
            if let financing = assets.first(where: { $0["id"] == item["loanId"] }) {
                NavigationLink {
                    WealthAssetDetail(id: financing.id, day: day)
                } label: {
                    LabeledContent("Financing", value: financing.planName)
                }
            }
            if !item["platform"].isNull { LabeledContent("Platform", value: item["platform"].string) }
            if !item["status"].isNull { LabeledContent("Status", value: item["status"].string) }
        }
    }

    private var priceHistory: some View {
        Section("Valuation History") {
            if prices.isEmpty { Text("No prices recorded.").foregroundStyle(.secondary) }
            ForEach(prices) { price in
                VStack(alignment: .leading, spacing: 6) {
                    let status = price.quoteStatus(on: day, using: value["price"])
                    LabeledContent {
                        Text(store.money(price["amount"].int, code)).monospacedDigit()
                    } label: {
                        Text(dayLabel(price.wealthDate))
                        Text([price.valuationSource, status].filter { !$0.isEmpty }.joined(separator: " · "))
                    }
                    if store.canEdit {
                        PlanCommand(
                            "Remove Price", "trash",
                            ["kind": "removeValue", "collection": "prices", "id": price["id"]],
                            message: "Remove this valuation from \(dayLabel(price.wealthDate))?", destructive: true
                        )
                        .font(.subheadline).buttonStyle(.borderless)
                    }
                }.padding(.vertical, 3)
            }
        }
    }
}

private struct ActivityHistory: View {
    @Environment(BudgetStore.self) private var store
    let asset: JSON
    let day: String
    private var code: String { asset.assetCurrency }

    private func undo(_ entry: JSON) -> JSON {
        var next = asset
        next["activity"] = .array(asset["activity"].array.filter { $0.id != entry.id })
        return ["kind": "asset", "value": next]
    }

    var body: some View {
        Section(asset.assetKind == "loan" ? "Payment History" : "Activity") {
            if asset["activity"].array.isEmpty { Text("No activity recorded.").foregroundStyle(.secondary) }
            ForEach(asset["activity"].array.sorted { $0.wealthDate > $1.wealthDate }) { entry in
                DisclosureGroup {
                    if entry.assetKind == "repayment" {
                        PlanValue("Principal", entry["amount"].int - entry["interest"].int, code)
                        PlanValue("Interest", entry["interest"].int, code)
                    }
                    if !entry["units"].isNull { LabeledContent("Units", value: entry["units"].string) }
                    if !entry["transactionId"].isNull,
                        let posted = store.data["transactions"].array.first(where: {
                            $0["id"] == entry["transactionId"]
                        })
                    {
                        NavigationLink {
                            TransactionDetail(entry: posted)
                        } label: {
                            TransactionRow(entry: posted)
                        }
                    } else {
                        Text("Recorded separately").foregroundStyle(.secondary)
                    }
                    if store.canEdit {
                        PlanCommand(
                            "Undo Activity", "arrow.uturn.backward", undo(entry),
                            message: "Remove this activity? Any linked transaction will stay in your ledger.",
                            destructive: true)
                    }
                } label: {
                    LabeledContent {
                        Text(store.money(entry["amount"].int, code)).monospacedDigit()
                    } label: {
                        Text(entry.assetKind.capitalized)
                        Text(dayLabel(entry.wealthDate) + (entry.wealthDate > day ? " · Later" : ""))
                    }
                }
            }
        }
    }
}

private struct RepaymentSchedule: View {
    @Environment(BudgetStore.self) private var store
    let loan: JSON
    @State private var schedule: [JSON] = []
    var body: some View {
        List {
            ForEach(schedule.indices, id: \.self) { index in
                let row = schedule[index]
                VStack(alignment: .leading, spacing: 6) {
                    Text("Month \(row["number"].int)").font(.headline)
                    PlanValue("Principal", row["principal"].int, loan.assetCurrency)
                    PlanValue("Interest", row["interest"].int, loan.assetCurrency)
                    PlanValue("Remaining", row["remaining"].int, loan.assetCurrency)
                }.padding(.vertical, 4)
            }
        }
        .task(id: loan) { schedule = (try? store.evaluate("paymentSchedule", [loan]).array) ?? [] }
        .navigationTitle("Repayment Schedule")
    }
}
