import Charts
import SwiftUI

extension JSON {
    var assetKind: String { self["kind"].string }
    var assetCurrency: String { self["currency"].string }
    var isHolding: Bool { ["holding", "watch"].contains(assetKind) }
    var wealthDate: String { self["date"].string }
    var valuationSource: String {
        switch self["source"].string {
        case "manual": "Manual"
        case "ecb": "ECB"
        case "lunchflow": "Lunch Flow"
        case "file": "File"
        default: self["source"].string
        }
    }
    func quoteStatus(on day: String, using current: JSON) -> String {
        if id == current.id { return "In use" }
        if wealthDate > day { return "Later" }
        if current["source"] == "manual" && self["source"] != "manual" { return "Overridden by manual entry" }
        return ""
    }
    func quoteDescription(on day: String, asset: JSON) -> String {
        if asset.wealthDate > day { return "Starts \(dayLabel(asset.wealthDate))" }
        let p = self["price"]
        guard !p.isNull else { return "Missing price" }
        return [
            dayLabel(p.wealthDate), p.valuationSource, self["stale"].bool ? "Stale" : "",
            self["alert"].bool ? "Target reached" : "",
        ]
        .filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

extension BudgetStore {
    func wealthMoney(_ amount: JSON, _ currency: String? = nil) -> String {
        amount.isNull ? "—" : money(amount.int, currency)
    }

    func quote(_ asset: JSON, on day: String) throws -> JSON {
        let prices = data["prices"].array.filter { $0["assetId"] == asset["id"] }
        return try evaluate("valuation", [["prices": .array(prices)], asset, .string(day)])
    }
}

struct WealthScreen: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected = ""
    @State private var history: [JSON] = []
    @State private var failure: String?
    @State private var editor: Editor?

    private enum Editor: String, Identifiable {
        case asset, loan, watch, account
        var id: Self { self }
    }
    private var day: String { selected.isEmpty ? store.today : selected }
    private var current: JSON { history.last ?? .null }
    private var active: Set<String> { Set(current["items"].array.map(\.id)) }
    private var watches: [JSON] {
        store.data["assets"].array.filter { $0.assetKind == "watch" && $0.wealthDate <= day }
    }
    private var inactive: [JSON] {
        let included = active.union(watches.map(\.id))
        return store.data["assets"].array.filter { !included.contains($0.id) }
    }
    private var refreshKey: String { "\(store.household.id)|\(store.data["revision"].int)|\(day)" }
    private var dateBinding: Binding<Date> {
        Binding(get: { dayDate(day) }, set: { selected = isoDay($0) })
    }

    var body: some View {
        List {
            Section {
                DatePicker(
                    "As of", selection: dateBinding, in: dayDate("0005-01-01")...dayDate("9997-12-31"),
                    displayedComponents: .date)
                if day != store.today { Button("Today") { selected = "" } }
                if let failure {
                    Text(failure).foregroundStyle(.secondary)
                } else if !history.isEmpty {
                    WealthHistory(history: history)
                    DisclosureGroup("Period Balances") {
                        ForEach(history.reversed(), id: \.snapshotDay) { snapshot in
                            Button {
                                selected = snapshot["day"].string
                            } label: {
                                LabeledContent(
                                    dayLabel(snapshot["day"].string), value: store.wealthMoney(snapshot["total"])
                                )
                                .monospacedDigit()
                            }
                        }
                    }
                }
            }
            Section {
                NavigationLink {
                    PriceBook(day: day)
                } label: {
                    Label("Prices & Exchange Rates", systemImage: "arrow.left.arrow.right.circle")
                }
                NavigationLink {
                    WealthProjection(day: day, total: current["total"])
                } label: {
                    Label("Growth & Retirement", systemImage: "chart.line.uptrend.xyaxis")
                }.disabled(history.isEmpty)
            }
            if !history.isEmpty {
                if current["rows"].array.isEmpty {
                    Section {
                        ContentUnavailableView(
                            "No Assets or Debt", systemImage: "building.columns",
                            description: Text("Add an account or track something you own or owe."))
                        if store.canEdit {
                            Button("Add Account") { editor = .account }
                            Button("Add Asset") { editor = .asset }
                            Button("Add Debt") { editor = .loan }
                        }
                    }
                } else {
                    WealthBreakdown(snapshot: current)
                }
            }
            if !watches.isEmpty {
                Section {
                    ForEach(watches) { asset in PriceLink(asset: asset, day: day) }
                } header: {
                    Text("Watchlist")
                } footer: {
                    Text("Watchlist items stay separate from net worth.")
                }
            }
            if !inactive.isEmpty {
                Section("Other Tracked Items") {
                    ForEach(inactive) { asset in
                        NavigationLink {
                            WealthAssetDetail(id: asset.id, day: day)
                        } label: {
                            LabeledContent(
                                asset.planName,
                                value: asset.wealthDate > day
                                    ? "Starts \(dayLabel(asset.wealthDate))" : "Account excluded")
                        }
                    }
                }
            }
        }
        .listSectionSpacing(16)
        .navigationTitle("Assets & Debt")
        .toolbar {
            if store.canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button("Add Asset", systemImage: "chart.bar") { editor = .asset }
                        Button("Add Debt", systemImage: "creditcard") { editor = .loan }
                        Button("Add to Watchlist", systemImage: "eye") { editor = .watch }
                        Button("Add Account", systemImage: "building.columns") { editor = .account }
                    } label: {
                        Label("Add Asset or Debt", systemImage: "plus")
                    }
                }
            }
        }
        .sheet(item: $editor) { item in
            if item == .account {
                AccountEditor()
            } else {
                WealthAssetEditor(store: store, day: day, kind: item == .asset ? "holding" : item.rawValue)
            }
        }
        .task(id: refreshKey) {
            do {
                history = try store.evaluate("wealthHistory", [store.data, .string(day)]).array
                failure = nil
            } catch {
                history = []
                failure = error.localizedDescription
            }
        }
        .refreshable { await store.refresh() }
    }
}

private struct WealthHistory: View {
    @Environment(BudgetStore.self) private var store
    let history: [JSON]
    @State private var scrub: Int?
    private var index: Int { min(max(0, scrub ?? history.count - 1), history.count - 1) }

    var body: some View {
        let last = history[index]
        let date = last["day"].string
        VStack(alignment: .leading, spacing: 8) {
            Text("Net Worth · \(dayLabel(date))").font(.subheadline).foregroundStyle(.secondary)
            Text(store.wealthMoney(last["total"])).font(.largeTitle.bold()).monospacedDigit()
                .lineLimit(1).minimumScaleFactor(0.5).contentTransition(.numericText())
            if last["total"].isNull {
                Label(
                    "Check missing balances, prices or exchange rates below.", systemImage: "exclamationmark.triangle"
                )
                .font(.footnote).foregroundStyle(.secondary)
            } else if index > 0 && !history[index - 1]["total"].isNull {
                let change = last["total"].int - history[index - 1]["total"].int
                let prefix = change > 0 ? "+" : ""
                Text("\(prefix)\(store.money(change)) this period").font(.subheadline.weight(.medium))
                    .foregroundStyle(change < 0 ? Color.orange : Color.secondary)
            }
            chart
            Divider()
            ViewThatFits(in: .horizontal) {
                HStack { totals(last) }
                VStack(alignment: .leading, spacing: 8) { totals(last) }
            }
        }.padding(.vertical, 5)
    }

    @ViewBuilder private func totals(_ snapshot: JSON) -> some View {
        ForEach(["assets", "debts"], id: \.self) { key in
            VStack(alignment: .leading, spacing: 3) {
                Text(key.capitalized).font(.subheadline).foregroundStyle(.secondary)
                Text(store.wealthMoney(snapshot[key])).font(.headline).monospacedDigit()
            }.fixedSize(horizontal: true, vertical: false).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var chart: some View {
        Chart {
            ForEach(history.indices, id: \.self) { i in
                let value = history[i]["total"]
                if !value.isNull {
                    let date = dayLabel(history[i]["day"].string)
                    let segment = history.prefix(i).filter { $0["total"].isNull }.count
                    LineMark(
                        x: .value("Period", i), y: .value("Net worth", value.int), series: .value("Segment", segment)
                    )
                    .foregroundStyle(Color.accentColor).lineStyle(StrokeStyle(lineWidth: 2.5))
                    .accessibilityHidden(true)
                    PointMark(x: .value("Period", i), y: .value("Net worth", value.int))
                        .foregroundStyle(Color.accentColor).symbolSize(i == index ? 65 : 20)
                        .accessibilityLabel(date).accessibilityValue(store.money(value.int))
                }
            }
            if let scrub {
                RuleMark(x: .value("Selected period", scrub)).foregroundStyle(.secondary).accessibilityHidden(true)
            }
        }
        .chartXScale(domain: 0...max(1, history.count - 1))
        .chartYAxis(.hidden)
        .chartXAxis {
            AxisMarks(values: [0, history.count / 2, history.count - 1]) { value in
                if let i = value.as(Int.self), history.indices.contains(i) {
                    AxisValueLabel { Text(dayDate(history[i]["day"].string), format: .dateTime.month().day()) }
                }
            }
        }
        .chartXSelection(value: $scrub)
        .frame(height: 136)
        .padding(.vertical, 6)
    }
}

private enum WealthGroup: String, CaseIterable {
    case accounts = "Accounts"
    case holding = "Investments"
    case property = "Property"
    case vehicle = "Vehicles"
    case other = "Other Assets"
    case debt = "Debts"
    static func group(_ row: JSON) -> Self {
        if row["debt"].bool { return .debt }
        if !row["account"].isNull { return .accounts }
        switch row["asset"].assetKind {
        case "holding": return .holding
        case "property": return .property
        case "vehicle": return .vehicle
        default: return .other
        }
    }
    var symbol: (String, Color) {
        switch self {
        case .accounts: ("building.columns.fill", .accentColor)
        case .holding: ("chart.line.uptrend.xyaxis", .teal)
        case .property: ("house.fill", .purple)
        case .vehicle: ("car.fill", .cyan)
        case .other: ("diamond.fill", .indigo)
        case .debt: ("creditcard.fill", .orange)
        }
    }
}

extension JSON {
    fileprivate var snapshotDay: String { self["day"].string }
    fileprivate var wealthRowID: String {
        self["account"].isNull ? "asset." + self["asset"].id : "account." + self["account"].id
    }
}

private struct WealthBreakdown: View {
    @Environment(BudgetStore.self) private var store
    let snapshot: JSON
    private var day: String { snapshot["day"].string }

    var body: some View {
        let groups = Dictionary(grouping: snapshot["rows"].array, by: WealthGroup.group)
        ForEach(WealthGroup.allCases, id: \.self) { group in
            if let rows = groups[group] {
                Section(group.rawValue) {
                    ForEach(rows, id: \.wealthRowID) { row in
                        NavigationLink {
                            if row["account"].isNull {
                                WealthAssetDetail(id: row["asset"].id, day: day)
                            } else {
                                WealthAccountDetail(id: row["account"].id, day: day)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                LedgerSymbol(icon: group.symbol.0, color: group.symbol.1)
                                VStack(alignment: .leading) {
                                    Text(row.planName)
                                    if row["value"].isNull {
                                        Text(row["account"].isNull ? "Missing price" : "Missing balance")
                                            .foregroundStyle(.orange)
                                    } else if row["amount"].isNull {
                                        Text("Missing \(row.assetCurrency) exchange rate").foregroundStyle(.orange)
                                    } else if row.assetCurrency != store.currency {
                                        Text(store.money(row["value"].int, row.assetCurrency)).foregroundStyle(
                                            .secondary)
                                    }
                                }.font(.subheadline)
                                Spacer()
                                Text(store.wealthMoney(row["amount"])).monospacedDigit().font(.body.weight(.medium))
                            }
                        }
                    }
                }
            }
        }
    }
}

struct PriceLink: View {
    @Environment(BudgetStore.self) private var store
    let asset: JSON
    let day: String
    @State private var value: JSON = .null
    var body: some View {
        NavigationLink {
            WealthAssetDetail(id: asset.id, day: day)
        } label: {
            LabeledContent {
                Text(store.wealthMoney(value["price"]["amount"], asset.assetCurrency)).monospacedDigit()
            } label: {
                Text([asset.planName, asset["symbol"].string].filter { !$0.isEmpty }.joined(separator: " · "))
                Text(value.quoteDescription(on: day, asset: asset))
            }
        }
        .task(id: "\(day)|\(store.data["revision"].int)") {
            value = (try? store.quote(asset, on: day)) ?? .null
        }
    }
}
