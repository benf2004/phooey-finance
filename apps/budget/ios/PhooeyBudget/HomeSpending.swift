import Charts
import SwiftUI

struct HomeSpending: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let count: Int
    @State private var selected: Int?
    @State private var expanded = false
    private var report: JSON { store.result["report"] }
    private var categories: [JSON] { report["categories"].array }
    private var slices: [JSON] { categories.filter { $0["amount"].int > 0 } }
    private var total: Int { slices.reduce(0) { $0 + $1["amount"].int } }
    private var active: JSON? {
        guard let selected else { return nil }
        var end = 0
        return slices.first { item in
            end += item["amount"].int
            return selected < end
        }
    }

    var body: some View {
        if categories.isEmpty {
            Label("No spending this period", systemImage: "chart.pie").foregroundStyle(Color.budgetMuted)
        } else {
            if total > 0 {
                Chart(slices) { item in
                    SectorMark(
                        angle: .value("Spending", item["amount"].int), innerRadius: .ratio(0.76), angularInset: 1
                    )
                    .foregroundStyle(categoryColor(store.category(item.id)))
                    .cornerRadius(4)
                    .opacity(active == nil || active?.id == item.id ? 1 : 0.38)
                    .accessibilityLabel(item["name"].string)
                    .accessibilityValue("\(store.money(item["amount"].int)), \(percentage(item))")
                }.frame(height: 208)
                    .chartAngleSelection(value: $selected)
                    .overlay {
                        if typeSize < .xxLarge {
                            totalLabel.frame(maxWidth: 134, maxHeight: 96).allowsHitTesting(false)
                        }
                    }
                    .onChange(of: report) { selected = nil }
                    .padding(.vertical, 4)
            }
            if typeSize >= .xxLarge || total == 0 { totalLabel.frame(maxWidth: .infinity) }
            ForEach(Array(categories.prefix(expanded ? categories.count : count))) { item in
                NavigationLink {
                    ReportItems(items: spendingItems(item, in: report), title: item["name"].string)
                } label: {
                    let layout =
                        typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(spacing: 10))
                    layout {
                        HStack(spacing: 8) {
                            Circle().fill(categoryColor(store.category(item.id))).frame(width: 11, height: 11)
                            Text(item["name"].string).font(.body.weight(.medium))
                        }
                        if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                        HStack {
                            Text(percentage(item)).font(.subheadline).foregroundStyle(Color.budgetMuted)
                            Text(store.money(item["amount"].int)).font(.subheadline.weight(.semibold))
                            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(.secondary)
                                .accessibilityHidden(true)
                        }.monospacedDigit().layoutPriority(1)
                    }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityIdentifier("home.category." + item.id)
            }
            if categories.count > count {
                Button {
                    expanded.toggle()
                } label: {
                    Label(expanded ? "Show Less" : "All Categories", systemImage: expanded ? "chevron.up" : "chevron.down")
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
            }
            if categories.contains(where: { $0["amount"].int < 0 }) {
                Text("Refunds reduce net spending. The chart and percentages use positive amounts.")
                    .font(.footnote).foregroundStyle(Color.budgetMuted)
            }
        }
    }

    private var totalLabel: some View {
        VStack(spacing: 4) {
            Text(active?["name"].string ?? "Net spending")
                .font(.subheadline).foregroundStyle(Color.budgetMuted).multilineTextAlignment(.center)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            Text(store.money(active?["amount"].int ?? report["expenses"].int))
                .font(.system(.title3, design: .rounded, weight: .bold)).monospacedDigit()
                .minimumScaleFactor(0.75).lineLimit(2)
        }.accessibilityElement(children: .combine)
    }
    private func percentage(_ item: JSON) -> String {
        if item["amount"].int < 0 { return "Refund" }
        guard total > 0 else { return "" }
        return (item["amount"].double / Double(total)).formatted(.percent.precision(.fractionLength(0)))
    }
}
