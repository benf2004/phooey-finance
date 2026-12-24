import Charts
import SwiftUI

/// The first point is the opening balance, when known. No synthetic values
/// precede an account's first snapshot or follow the household's current day.
struct HomeBalance: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceTransparency) private var opaque
    @State private var selection: Double?
    var openPlan: () -> Void

    var body: some View {
        let series = store.result["cashHistory"].array
        VStack(alignment: .leading, spacing: 7) {
            PeriodPicker().padding(.top, -6)
            if let last = series.last, let first = series.first {
                let picked = selection.map { min(max(Int($0.rounded()), 0), series.count - 1) }
                let current = picked.map { series[$0] } ?? last
                VStack(alignment: .leading, spacing: 3) {
                    let layout = textSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                        : AnyLayout(HStackLayout(spacing: 6))
                    layout {
                        Text("Cash balance").font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                        if !textSize.isAccessibilitySize { Spacer(minLength: 0) }
                        if picked != nil {
                            Button {
                                selection = nil
                            } label: {
                                Label(dayLabel(current["day"].string), systemImage: "xmark.circle.fill")
                                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless).accessibilityHint("Clear chart selection")
                            .accessibilityIdentifier("cash.clearSelection")
                        } else {
                            Text(dayLabel(current["day"].string))
                                .font(.subheadline).foregroundStyle(Color.budgetMuted)
                                .frame(minHeight: 44)
                        }
                    }
                    .padding(.top, -6)
                    .padding(.bottom, -7)
                    Text(store.money(current["balance"].int))
                        .font(.system(.largeTitle, design: .rounded, weight: .bold))
                        .foregroundStyle(Color.budgetInk).monospacedDigit()
                        .minimumScaleFactor(0.75).lineLimit(2)
                    if series.count > 1 {
                        comparison(current["balance"].int - first["balance"].int, since: first["day"].string)
                    }
                }
                if series.count > 1 { chart(series, selected: picked) }
            } else {
                let future = store.planStart > store.today
                Label(future ? "No balance yet" : "No cash balance this period", systemImage: "banknote")
                    .font(.headline).foregroundStyle(Color.budgetMuted)
                if future {
                    Button("Today") { store.day = store.today }.frame(minHeight: 44)
                }
            }
            if !store.planRows.isEmpty {
                Divider()
                Button(action: openPlan) {
                    let left = store.result["planned"]["remaining"].int
                    let layout =
                        textSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading))
                        : AnyLayout(HStackLayout())
                    layout {
                        Text(left < 0 ? "Over budget" : "Left to spend").font(.body.weight(.medium))
                        if !textSize.isAccessibilitySize { Spacer(minLength: 5) }
                        HStack {
                            Text(store.money(abs(left))).font(.headline).monospacedDigit()
                                .foregroundStyle(left < 0 ? Color.budgetNegative : Color.budgetPositive)
                            Image(systemName: "chevron.forward").font(.caption.bold()).foregroundStyle(
                                Color.budgetMuted
                            )
                            .accessibilityHidden(true)
                        }
                    }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityHint("Open spending limits").accessibilityIdentifier("home.plan")
                    .padding(.bottom, -10)
            }
        }
        .budgetSurface()
        .onChange(of: series) { selection = nil }
        .onChange(of: store.day) { selection = nil }
    }

    private func comparison(_ change: Int, since date: String) -> some View {
        let layout =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3)) : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            HStack(spacing: 3) {
                Image(systemName: change == 0 ? "equal" : (change > 0 ? "arrow.up.right" : "arrow.down.right"))
                    .font(.caption.bold()).accessibilityHidden(true)
                Text((change > 0 ? "+" : "") + store.money(change)).fontWeight(.semibold).monospacedDigit()
            }
            .foregroundStyle(change == 0 ? Color.budgetMuted : change > 0 ? Color.budgetPositive : Color.budgetNegative)
            Text("since \(dayDate(date).formatted(.dateTime.month(.abbreviated).day()))")
                .foregroundStyle(Color.budgetMuted)
        }.font(.subheadline).accessibilityElement(children: .combine)
    }

    private func chart(_ series: [JSON], selected: Int?) -> some View {
        let heights = series.map { $0["balance"].double }
        let low = heights.min() ?? 0
        let high = heights.max() ?? 0
        let space = max(1, (high - low) * 0.14)
        let base = low - space
        let point = selected ?? (series.count - 1)
        return VStack(spacing: 6) {
            Chart {
                ForEach(series.indices, id: \.self) { i in
                    let x = Double(i)
                    let y = heights[i]
                    if !opaque {
                        AreaMark(x: .value("Day", x), yStart: .value("Baseline", base), yEnd: .value("Balance", y))
                            .interpolationMethod(.monotone)
                            .foregroundStyle(
                                LinearGradient(
                                    colors: [.accentColor.opacity(0.21), .accentColor.opacity(0.01)], startPoint: .top,
                                    endPoint: .bottom)
                            )
                            .accessibilityHidden(true)
                    }
                    LineMark(x: .value("Day", x), y: .value("Balance", y))
                        .interpolationMethod(.monotone).lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round))
                        .foregroundStyle(Color.accentColor)
                        .accessibilityLabel(dayLabel(series[i]["day"].string))
                        .accessibilityValue(store.money(series[i]["balance"].int))
                }
                if selected != nil {
                    RuleMark(x: .value("Day", Double(point)))
                        .foregroundStyle(Color.budgetMuted).lineStyle(StrokeStyle(dash: [4, 3]))
                        .accessibilityHidden(true)
                }
                PointMark(x: .value("Day", Double(point)), y: .value("Balance", heights[point]))
                    .foregroundStyle(Color.accentColor).symbolSize(85).accessibilityHidden(true)
            }
            .chartYScale(domain: base...(high + space))
            .chartXAxis(.hidden).chartYAxis(.hidden)
            .chartXSelection(value: $selection)
            .chartGesture { proxy in
                SpatialTapGesture().onEnded { proxy.selectXValue(at: $0.location.x) }
            }
            .frame(height: 108).accessibilityIdentifier("cash.chart")
            HStack {
                let ticks =
                    textSize.isAccessibilitySize || series.count < 6
                    ? [0, series.count - 1] : [0, (series.count - 1) / 2, series.count - 1]
                ForEach(ticks, id: \.self) { index in
                    if index > 0 { Spacer(minLength: 3) }
                    Text(dayDate(series[index]["day"].string).formatted(.dateTime.month(.abbreviated).day()))
                }
            }.font(.caption).foregroundStyle(Color.budgetMuted).accessibilityHidden(true)
        }
    }
}
