import SwiftUI
import WidgetKit

private struct Entry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, snapshot: nil) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: .now, snapshot: context.isPreview ? nil : WidgetFile.shared?.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        let record = WidgetFile.shared?.read()
        let dates = [now] + (record?.changeDates(after: now) ?? [])
        let entries = dates.map { Entry(date: $0, snapshot: record) }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(3600))))
    }
}

private protocol PanelWidget: Widget {
    var metric: BudgetMetric { get }
}

private struct Available: PanelWidget { let metric = BudgetMetric.available }
private struct Spending: PanelWidget { let metric = BudgetMetric.spending }
private struct Balances: PanelWidget { let metric = BudgetMetric.balances }

extension PanelWidget {
    private var subtitle: String {
        switch metric {
        case .spending: "Net spending this month, after refunds."
        case .balances: "Cash and how it’s changed this month."
        case .available: "What’s left in this budget period."
        }
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: metric.kind, provider: Provider()) { entry in
            PanelEntry(metric: metric, entry: entry)
        }
        .configurationDisplayName(metric.title)
        .description(subtitle)
        .supportedFamilies(BudgetMetric.families)
    }
}

private struct PanelEntry: View {
    let metric: BudgetMetric
    let entry: Entry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        BudgetPanel(metric: metric, family: family, snapshot: entry.snapshot, date: entry.date)
            .widgetURL(entry.snapshot == nil ? WidgetRoute.settings.url : WidgetRoute(rawValue: metric.rawValue)?.url)
            .containerBackground(.background, for: .widget)
    }
}

@main
struct BudgetWidgets: WidgetBundle {
    var body: some Widget {
        Available()
        Spending()
        Balances()
    }
}
