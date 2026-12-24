import SwiftUI
import WidgetKit

struct BudgetPanel: View {
    let metric: BudgetMetric
    let family: WidgetFamily
    let snapshot: WidgetSnapshot?
    let date: Date
    @Environment(\.colorScheme) private var scheme
    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.redactionReasons) private var redaction
    @Environment(\.dynamicTypeSize) private var type
    private var accent: Color {
        if mode != .fullColor { return .primary }
        return scheme == .dark ? Color(red: 0.6, green: 187/255, blue: 1)
            : Color(red: 32/255, green: 86/255, blue: 217/255)
    }
    private var muted: Color {
        if mode != .fullColor { return .primary }
        return scheme == .dark ? Color(white: 0.75) : Color(red: 0.32, green: 0.38, blue: 0.46)
    }
    private var title: String {
        if metric == .available { return "Budget" }
        if metric == .balances, case .current(let totals, _) = state, totals.cash == nil { return "Balances" }
        if metric == .balances && small { return "Cash" }
        return metric.title
    }
    private var small: Bool { family == .systemSmall }
    private var large: Bool { family == .systemLarge }
    private var compact: Bool { type >= .xxLarge }
    private var state: WidgetSnapshot.State {
        WidgetSnapshot.state(snapshot, at: date, redacted: !redaction.isEmpty || mode == .vibrant)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: large ? 10 : 4) {
            HStack(spacing: 6) {
                Image(systemName: metric.symbol).foregroundStyle(accent).widgetAccentable().accessibilityHidden(true)
                Text(title).fontWeight(.semibold)
                Spacer(minLength: 0)
            }
            .font(.subheadline).lineLimit(1).minimumScaleFactor(0.72)
            switch state {
            case .hidden: placeholder("Open Budget", "lock.fill")
            case .setup: placeholder("Set up widgets", "arrow.up.right")
            case .expired: placeholder("Open to refresh", "arrow.clockwise")
            case .empty: placeholder("No accounts", "wallet.bifold")
            case .current(let totals, let status):
                if metric == .available && totals.budget == nil {
                    placeholder("No limits yet", "list.bullet.rectangle")
                } else if metric == .balances && totals.cash == nil && totals.worth == nil {
                    placeholder("No balances yet", "wallet.bifold")
                } else {
                    content(totals)
                    footer(status)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .privacySensitive()
    }

    private func placeholder(_ label: String, _ icon: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Spacer(minLength: 2)
            Image(systemName: icon).font(.title2).foregroundStyle(accent).accessibilityHidden(true)
            Text(label).font(.headline).minimumScaleFactor(0.8).lineLimit(2)
        }
    }

    @ViewBuilder private func content(_ totals: WidgetSnapshot.Totals) -> some View {
        if small {
            headline(totals)
            if !compact { graphic(totals).frame(maxHeight: 46) }
            Spacer(minLength: 0)
        } else if large {
            headline(totals)
            graphic(totals).frame(maxWidth: .infinity)
            Divider()
            details(totals)
        } else {
            HStack(spacing: 12) {
                headline(totals).frame(maxWidth: .infinity, alignment: .leading)
                graphic(totals).frame(maxWidth: .infinity)
            }
        }
    }

    private func headline(_ t: WidgetSnapshot.Totals) -> some View {
        let amount = metric == .available ? t.budget?.remaining : metric == .balances ? (t.cash ?? t.worth) : t.spending
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = .autoupdatingCurrent
        let month = calendar.shortMonthSymbols[t.month - 1]
        let caption = switch metric {
        case .available: (amount ?? 0) < 0 ? "Over budget" : "Left this period"
        case .spending: month + " to date"
        case .balances: t.cash == nil ? "Net worth" : month + " · " + t.currency
        }
        return VStack(alignment: .leading, spacing: 1) {
            Text(amount.map(t.money) ?? "—")
                .font(.system(large ? .largeTitle : .title, design: .rounded, weight: .bold))
                .monospacedDigit().lineLimit(1).minimumScaleFactor(0.48).allowsTightening(true)
            Text(caption).foregroundStyle(muted).font(.caption).lineLimit(1).minimumScaleFactor(0.75)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func graphic(_ t: WidgetSnapshot.Totals) -> some View {
        if metric == .available, let plan = t.budget {
            let ratio = plan.capacity > 0 ? Double(plan.spent) / Double(plan.capacity) : 0
            let fill = min(1, max(0, ratio))
            let color = plan.remaining < 0 && mode == .fullColor ? Color.red : accent
            if small || plan.capacity <= 0 {
                VStack(alignment: .leading, spacing: 5) {
                    if plan.capacity > 0 {
                        ProgressView(value: fill).tint(color).widgetAccentable()
                    }
                    Text("Spent " + t.money(plan.spent)).font(.caption2).foregroundStyle(muted)
                        .lineLimit(1).minimumScaleFactor(0.7)
                }
            } else {
                ZStack {
                    Circle().stroke(color.opacity(0.15), lineWidth: large ? 13 : 8)
                    Circle().trim(from: 0, to: fill)
                        .stroke(color, style: StrokeStyle(lineWidth: large ? 13 : 8, lineCap: .round))
                        .rotationEffect(.degrees(-90)).widgetAccentable()
                    VStack(spacing: 0) {
                        Text(ratio.formatted(.percent.precision(.fractionLength(0))))
                            .font(.system(large ? .title : .subheadline, design: .rounded, weight: .bold))
                        Text("spent").foregroundStyle(muted).font(.caption2)
                    }
                    .lineLimit(1).minimumScaleFactor(0.5).padding(8)
                }
                .aspectRatio(1, contentMode: .fit).padding(large ? 8 : 5)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Spent " + ratio.formatted(.percent.precision(.fractionLength(0))))
            }
        } else {
            let series = metric == .spending ? t.daily : t.history
            if series.isEmpty || (metric == .spending && series.allSatisfy({ $0 == 0 })) {
                if !small && metric == .spending {
                    Text("No spending yet").font(.subheadline).foregroundStyle(muted)
                } else {
                    Spacer(minLength: 0)
                }
            } else {
                VStack(spacing: 3) {
                    MiniTrend(values: series, bars: metric == .spending, color: accent)
                        .widgetAccentable().accessibilityHidden(true)
                    if large && !compact && t.daily.count > 1 {
                        HStack {
                            Text(metric == .balances ? "Opening" : "Day 1")
                            Spacer()
                            Text("Day \(t.daily.count)")
                        }.font(.caption2).foregroundStyle(muted)
                    }
                }
            }
        }
    }

    private func details(_ t: WidgetSnapshot.Totals) -> some View {
        VStack(spacing: 5) {
            switch metric {
            case .spending:
                row("Income", t.money(t.income))
                row("Net cash flow", t.money(t.income - t.spending))
            case .available:
                if let plan = t.budget {
                    row("Spent", t.money(plan.spent))
                    row("Budget", t.money(plan.capacity))
                }
            case .balances:
                row("Net worth", t.worth.map(t.money) ?? "Unavailable")
                if let start = t.history.first, let cash = t.cash {
                    let difference = cash - start
                    row("Cash change", (difference > 0 ? "+" : "") + t.money(difference))
                }
            }
        }
    }

    private func row(_ label: String, _ number: String) -> some View {
        HStack {
            Text(label).foregroundStyle(muted)
            Spacer(minLength: 4)
            Text(number).monospacedDigit().fontWeight(.semibold)
        }.font(.subheadline).lineLimit(1).minimumScaleFactor(0.65).accessibilityElement(children: .combine)
    }

    @ViewBuilder private func footer(_ status: String?) -> some View {
        if let snapshot {
            HStack(spacing: 4) {
                if status != nil {
                    Image(systemName: snapshot.pending ? "clock" : snapshot.offline ? "wifi.slash" : "clock.arrow.circlepath")
                        .accessibilityHidden(true)
                }
                Text(status ?? "Updated")
                if !small || status == nil || (!snapshot.pending && !snapshot.offline) {
                    Text(snapshot.updated, style: .time)
                }
            }
            .font(.caption2).foregroundStyle(muted).lineLimit(1).minimumScaleFactor(0.75)
            .accessibilityElement(children: .combine)
        }
    }
}

private struct MiniTrend: View {
    let values: [Int]
    let bars: Bool
    let color: Color

    var body: some View {
        Canvas { context, size in
            let points = values.map { Double($0) }
            guard let minimum = points.min(), let maximum = points.max(), size.width > 6, size.height > 8 else { return }
            let low = bars ? min(minimum, 0) : minimum
            let high = bars ? max(maximum, 0) : maximum
            let width = size.width - 6, height = size.height - 8
            func y(_ value: Double) -> CGFloat {
                guard high > low else { return size.height / 2 }
                return 4 + height * (high - value) / (high - low)
            }
            if bars {
                let step = width / CGFloat(max(7, points.count))
                for (index, value) in points.enumerated() {
                    let rect = CGRect(x: 3 + CGFloat(index) * step, y: min(y(0), y(value)),
                        width: step * 0.76, height: max(2, abs(y(value) - y(0))))
                    context.fill(Path(roundedRect: rect, cornerRadius: min(4, step / 3)),
                        with: .color(color.opacity(value == 0 ? 0.2 : 1)))
                }
            } else {
                let step = width / CGFloat(max(points.count - 1, 1))
                var path = Path()
                for (index, value) in points.enumerated() {
                    let point = CGPoint(x: 3 + CGFloat(index) * step, y: y(value))
                    if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
                }
                guard let end = path.currentPoint else { return }
                var area = path
                area.addLine(to: CGPoint(x: end.x, y: size.height))
                area.addLine(to: CGPoint(x: 3, y: size.height))
                area.closeSubpath()
                context.fill(area, with: .linearGradient(Gradient(colors: [color.opacity(0.25), color.opacity(0.02)]),
                    startPoint: .zero, endPoint: CGPoint(x: 0, y: size.height)))
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: 2.5, lineJoin: .round))
                context.fill(Path(ellipseIn: CGRect(x: end.x - 3, y: end.y - 3, width: 6, height: 6)), with: .color(color))
            }
        }
    }
}
