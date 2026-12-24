#if targetEnvironment(simulator)
import SwiftUI
import WidgetKit
import XCTest
@testable import PhooeyBudget

/// Render the extension's actual content in a native simulator window. WidgetKit owns
/// the outer shape and margins on a Home Screen, so these tests supply that shell.
final class WidgetRenderTests: XCTestCase {
    @MainActor func testWidgetSizes() async throws {
        let data = try TestHousehold.load(includeTransfers: true)
        let totals = try LedgerEngine().call("widgetTotals", [data, .string(householdDay(data))])
        let decoded = try JSONDecoder().decode(WidgetSnapshot.Totals.self, from: totals.encoded())
        XCTAssertTrue(decoded.valid)
        let now = Date()
        let value = WidgetSnapshot(updated: now, expires: now.addingTimeInterval(3600), offline: false,
            pending: false, totals: decoded)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let pad = scene.traitCollection.userInterfaceIdiom == .pad
        let sm: CGFloat = pad ? 170 : 158
        let wide: CGFloat = pad ? 378 : 338
        let tall: CGFloat = pad ? 378 : 354
        let window = UIWindow(windowScene: scene)
        window.windowLevel = .alert + 1
        let host = UIHostingController(rootView: AnyView(EmptyView()))
        host.view.backgroundColor = .clear
        host.safeAreaRegions = []
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        for metric in BudgetMetric.allCases {
            for family in BudgetMetric.families {
                let width = family == .systemSmall ? sm : wide
                let height = family == .systemLarge ? tall : sm
                let size = family == .systemSmall ? "Small" : family == .systemMedium ? "Medium" : "Large"
                let name = metric.rawValue + size
                for dark in [false, true] {
                    try await capture(name + (dark ? "Dark" : ""), in: window, snapshot: value, metric: metric,
                        family: family, width: width, height: height, dark: dark, date: now)
                }
            }
        }
        let offline = WidgetSnapshot(updated: now, expires: now.addingTimeInterval(3600), offline: true,
            pending: false, totals: decoded)
        let empty = WidgetSnapshot(updated: now, expires: now.addingTimeInterval(3600), offline: false,
            pending: false, totals: nil)
        for (name, snapshot) in [("Offline", offline), ("Empty", empty), ("Setup", nil),
            ("Redacted", value), ("Expired", value), ("LargeText", value)] {
            try await capture(name, in: window, snapshot: snapshot, metric: .available,
                family: .systemSmall, width: 148, height: 148, dark: false,
                date: name == "Expired" ? value.expires : now)
        }
    }

    @MainActor private func capture(_ name: String, in window: UIWindow, snapshot: WidgetSnapshot?,
        metric: BudgetMetric, family: WidgetFamily, width: CGFloat, height: CGFloat, dark: Bool, date: Date
    ) async throws {
        let panel = BudgetPanel(metric: metric, family: family, snapshot: snapshot, date: date)
            .padding(16).frame(width: width, height: height)
            .background(dark ? Color(white: 0.105) : .white)
            .clipShape(RoundedRectangle(cornerRadius: 23, style: .continuous))
            .environment(\.colorScheme, dark ? .dark : .light)
            .environment(\.dynamicTypeSize, name == "LargeText" ? .accessibility3 : .large)
            .redacted(reason: name == "Redacted" ? .privacy : [])
        let host = try XCTUnwrap(window.rootViewController as? UIHostingController<AnyView>)
        host.rootView = AnyView(panel)
        host.view.layoutIfNeeded()
        try await Task.sleep(for: .milliseconds(120))
        let frame = CGRect(x: (host.view.bounds.width - width) / 2, y: (host.view.bounds.height - height) / 2,
            width: width, height: height)
        let renderer = UIGraphicsImageRenderer(size: frame.size)
        let png = renderer.pngData { context in
            context.cgContext.translateBy(x: -frame.minX, y: -frame.minY)
            XCTAssertTrue(host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true))
        }
        let image = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }
}
#endif
