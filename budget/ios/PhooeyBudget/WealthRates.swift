import Charts
import SwiftUI
import UniformTypeIdentifiers

struct PriceBook: View {
    @Environment(BudgetStore.self) private var store
    let day: String
    @State private var addingRate = false
    @State private var choosing = false
    @State private var file: PriceReview?
    @State private var refreshing = false
    @State private var failure: String?
    @State private var notice = ""
    private var records: [JSON] { store.data["assets"].array.filter { $0.assetKind != "loan" } }

    private func updateRates() {
        guard store.planWritable, !refreshing, !store.isDemo else { return }
        refreshing = true
        notice = ""
        Task {
            defer { refreshing = false }
            do {
                _ = try await store.request("/rates", method: "POST", body: [:])
                await store.refresh()
                notice = "Reference rates updated."
            } catch { failure = error.localizedDescription }
        }
    }

    private func preview(_ result: Result<URL, Error>) {
        do {
            let url = try result.get()
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: 500_001) ?? Data()
            guard data.count <= 500_000 else { throw BudgetFailure("Choose a CSV no larger than 500 KB.") }
            guard let text = String(data: data, encoding: .utf8) else {
                throw BudgetFailure("Save the CSV with UTF-8 encoding.")
            }
            let ledger: JSON = ["assets": store.data["assets"], "prices": store.data["prices"]]
            let rows = try store.evaluate("previewPrices", [ledger, .string(text)]).array
            file = PriceReview(rows: rows)
        } catch { failure = error.localizedDescription }
    }

    var body: some View {
        List {
            Section {
                if records.isEmpty { Text("Add an asset to record prices.").foregroundStyle(.secondary) }
                ForEach(records) { asset in PriceLink(asset: asset, day: day) }
                if store.canEdit {
                    Button {
                        choosing = true
                    } label: {
                        Label("Import Price CSV", systemImage: "square.and.arrow.down")
                    }
                    .disabled(!store.planWritable || records.isEmpty)
                }
            } header: {
                Text("Prices on \(dayLabel(day))")
            } footer: {
                Text(
                    "Manual prices override imported and provider prices. For CSV imports, use Symbol, Date, Price, Currency in that order. Include up to 250 prices and use YYYY-MM-DD dates."
                )
            }
            Section {
                if store.canEdit {
                    Button {
                        addingRate = true
                    } label: {
                        Label("Add Exchange Rate", systemImage: "plus.circle")
                    }
                    if !store.isDemo {
                        Button(action: updateRates) {
                            if refreshing {
                                ProgressView()
                            } else {
                                Label("Refresh ECB Rates", systemImage: "arrow.clockwise")
                            }
                        }.disabled(!store.planWritable || refreshing)
                    }
                }
                if !notice.isEmpty { Text(notice).foregroundStyle(.secondary) }
                ExchangeRateList(day: day)
            } header: {
                Text("Exchange Rates")
            } footer: {
                Text("Manual exchange rates take priority over ECB reference rates until removed.")
            }
        }
        .navigationTitle("Prices & Rates")
        .sheet(isPresented: $addingRate) { ExchangeRateEditor(store: store, day: day) }
        .sheet(item: $file) { review in PriceReviewSheet(review: review) }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.commaSeparatedText], onCompletion: preview)
        .alert("Couldn’t Update", isPresented: Binding(get: { failure != nil }, set: { _ in failure = nil })) {
            Button("OK") {}
        } message: {
            Text(failure ?? "")
        }
    }
}

private struct PriceReview: Identifiable {
    let id = UUID()
    let rows: [JSON]
}

private struct PriceReviewSheet: View {
    let review: PriceReview
    private var invalid: Bool { review.rows.isEmpty || review.rows.contains { $0["value"].isNull } }
    private func prices() throws -> JSON {
        guard !invalid else {
            throw BudgetFailure("Correct the flagged rows in your file, then choose the file again.")
        }
        return .array(review.rows.map { ["kind": "price", "value": $0["value"]] })
    }
    var body: some View {
        PlanForm("Review Prices", saveLabel: "Import", saveDisabled: invalid, action: prices) {
            if invalid {
                Label(
                    "Correct the flagged rows in your file before importing.", systemImage: "exclamationmark.triangle")
            }
            Section("\(review.rows.count) Prices") {
                ForEach(review.rows.indices, id: \.self) { index in
                    let row = review.rows[index]
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Row \(row["line"].int)").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        Text(row["label"].string)
                        if !row["error"].isNull {
                            Label(row["error"].string, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                        }
                        if !row["override"].isNull {
                            Text("Overridden by manual price from \(dayLabel(row["override"].string))").foregroundStyle(
                                .secondary)
                        }
                    }
                }
            }
        }
    }
}

private struct ExchangeRateList: View {
    @Environment(BudgetStore.self) private var store
    let day: String

    private func display(_ rate: JSON) -> String {
        "1 \(rate["from"].string) = \(rate["value"].string) \(rate["to"].string)"
    }
    private func effective(_ rates: [JSON]) -> JSON {
        let eligible = rates.filter { $0.wealthDate <= day }.sorted { $0.wealthDate < $1.wealthDate }
        return eligible.last { $0["source"] == "manual" } ?? eligible.last ?? .null
    }

    var body: some View {
        let groups = Dictionary(grouping: store.data["rates"].array) { row in
            [row["from"].string, row["to"].string].sorted().joined(separator: " / ")
        }
        if groups.isEmpty { Text("No rates recorded.").foregroundStyle(.secondary) }
        ForEach(groups.keys.sorted(), id: \.self) { pair in
            let list = groups[pair] ?? []
            let active = effective(list)
            DisclosureGroup {
                ForEach(list.sorted { $0.wealthDate > $1.wealthDate }) { rate in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(display(rate)).monospacedDigit()
                        let status = rate.quoteStatus(on: day, using: active)
                        Text(
                            [dayLabel(rate.wealthDate), rate.valuationSource, status].filter { !$0.isEmpty }.joined(
                                separator: " · ")
                        )
                        .font(.footnote).foregroundStyle(.secondary)
                        if store.canEdit {
                            PlanCommand(
                                "Remove Rate", "trash",
                                ["kind": "removeValue", "id": rate["id"], "collection": "rates"],
                                message: "Remove \(display(rate)) from \(dayLabel(rate.wealthDate))?", destructive: true
                            )
                            .font(.subheadline).buttonStyle(.borderless)
                        }
                    }.padding(.vertical, 3)
                }
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(pair)
                    Text(
                        active.isNull
                            ? "No rate on this date"
                            : "\(display(active)) · \(active.valuationSource) · \(dayLabel(active.wealthDate))"
                    )
                    .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct WealthProjection: View {
    @Environment(BudgetStore.self) private var store
    let day: String
    let total: JSON
    @State private var contribution = "0"
    @State private var growth = "5"
    @State private var years = "10"
    @State private var spending = ""
    private var year: Int { Int(day.prefix(4)) ?? 0 }
    private var points: [JSON] {
        let rawGrowth = growth.ledgerTrim.replacingOccurrences(of: Locale.current.decimalSeparator ?? ".", with: ".")
            .replacingOccurrences(of: "−", with: "-")
        guard !total.isNull, let deposit = minorUnits(contribution, store.currency), deposit >= 0,
            let rate = Double(rawGrowth), (-100...100).contains(rate),
            let n = Int(years), (1...100).contains(n)
        else { return [] }
        return (try? store.evaluate("projectionSeries", [total, .int(deposit), .int(n), .double(rate)]).array) ?? []
    }

    var body: some View {
        let series = points
        Form {
            Section {
                LabeledContent("Net worth", value: store.wealthMoney(total))
                PlanMoney("Annual contribution", $contribution)
                LedgerField("Annual growth (%)", $growth, keyboard: .numbersAndPunctuation)
                LedgerField("Years", $years, keyboard: .numberPad)
            } header: {
                Text("Starting \(dayLabel(day))")
            } footer: {
                Text(
                    "This illustration assumes constant annual growth and year-end contributions. It excludes taxes and inflation. Your accounts stay unchanged."
                )
            }
            if total.isNull {
                Text("Resolve missing balances, prices or rates in Assets & Debt to see your projection.")
            } else if series.isEmpty {
                Text(
                    "Check the contribution, growth between −100% and 100%, and a term of 1 to 100 years. Very large projections can exceed the supported range."
                )
            } else {
                Section("Projected Net Worth") {
                    GrowthChart(points: series, year: year)
                    DisclosureGroup("Yearly Values") {
                        ForEach(series.indices, id: \.self) { i in PlanValue(String(year + i), series[i].int) }
                    }
                }
            }
            Section {
                PlanMoney("Annual spending", $spending)
                if !spending.isEmpty {
                    if let annual = minorUnits(spending, store.currency), annual >= 0 {
                        PlanValue("Retirement target", annual * 25).fontWeight(.semibold)
                    } else {
                        Text("Enter annual spending of zero or more.").foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text("Retirement")
            } footer: {
                Text(
                    "A 4% withdrawal rate gives an illustrative target of 25 times your annual spending. Changing spending only affects the target."
                )
            }
        }
        .navigationTitle("Growth & Retirement")
        .scrollDismissesKeyboard(.interactively)
    }
}

private struct GrowthChart: View {
    @Environment(BudgetStore.self) private var store
    let points: [JSON]
    let year: Int
    @State private var selected: Int?
    private var index: Int { min(max(0, selected ?? points.count - 1), points.count - 1) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("In \(String(year + index))").font(.subheadline).foregroundStyle(.secondary)
            Text(store.money(points[index].int)).font(.title.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(
                0.5)
            Chart {
                ForEach(points.indices, id: \.self) { i in
                    let value = points[i].int
                    AreaMark(x: .value("Year", i), y: .value("Net worth", value))
                        .foregroundStyle(
                            LinearGradient(
                                colors: [.accentColor.opacity(0.25), .clear], startPoint: .top, endPoint: .bottom)
                        )
                        .accessibilityHidden(true)
                    LineMark(x: .value("Year", i), y: .value("Net worth", value))
                        .foregroundStyle(Color.accentColor)
                        .accessibilityLabel(String(year + i)).accessibilityValue(store.money(value))
                }
                PointMark(x: .value("Year", index), y: .value("Net worth", points[index].int))
                    .foregroundStyle(Color.accentColor).accessibilityHidden(true)
            }
            .chartXSelection(value: $selected)
            .chartYAxis(.hidden)
            .chartXAxis {
                AxisMarks(values: points.count > 2 ? [0, points.count / 2, points.count - 1] : [0, 1]) { value in
                    if let i = value.as(Int.self) { AxisValueLabel { Text(String(year + i)) } }
                }
            }
            .frame(height: 172)
        }.padding(.vertical, 6)
    }
}
