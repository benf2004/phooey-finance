import XCTest

final class ComponentTests: XCTestCase {
    @MainActor private func start(_ flags: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = flags
        app.launch()
        return app
    }

    @MainActor private func record(_ app: XCUIApplication, _ name: String) {
        let item = XCTAttachment(screenshot: app.screenshot())
        item.name = name
        item.lifetime = .keepAlways
        add(item)
    }

    @MainActor func testSettingsAndPreferences() {
        let app = start()
        let menu = app.buttons["Household"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 12))
        menu.tap()
        app.buttons["Household Settings"].firstMatch.tap()
        let prefs = app.buttons["Preferences"].firstMatch
        XCTAssertTrue(prefs.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["River household"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "· Owner")).firstMatch.exists)
        record(app, "Settings")
        prefs.tap()
        XCTAssertTrue(app.navigationBars["Preferences"].waitForExistence(timeout: 5))
        record(app, "Preferences")
    }

    @MainActor func testFirstAccount() {
        let app = start(["-emptyLedger"])
        let add = app.buttons["account.first"].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 12))
        record(app, "EmptyHome")
        app.buttons["Accounts"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Accounts"].waitForExistence(timeout: 6))
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertTrue(add.isHittable)
        XCTAssertGreaterThan(add.frame.width, add.frame.height)
        XCTAssertGreaterThanOrEqual(add.frame.height, 44)
        record(app, "EmptyAccounts")
        add.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        record(app, "NewAccount")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 6))
    }

    @MainActor func testOpeningAndRecovery() {
        let app = start(["-retryFirstLoad"])
        XCTAssertTrue(app.activityIndicators.firstMatch.waitForExistence(timeout: 8))
        record(app, "Loading")
        let refresh = app.buttons["Try Again"].firstMatch
        XCTAssertTrue(refresh.waitForExistence(timeout: 9))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        record(app, "Retry")
        refresh.tap()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 8))
    }

    @MainActor func testReselectScheduledPayment() {
        let app = start(["-scheduledEntry"])
        let accounts = app.buttons["Accounts"].firstMatch
        XCTAssertTrue(accounts.waitForExistence(timeout: 12))
        accounts.tap()
        app.buttons["accounts.transactions"].firstMatch.tap()
        app.buttons["transactions.row.recent0"].firstMatch.tap()
        app.buttons["transaction.edit"].firstMatch.tap()
        let payment = app.buttons["Scheduled payment"].firstMatch
        // Dismissing the nested chooser can change the visible part of the
        // editor sheet on iPad. Scroll the form before checking the last row.
        func revealPayment(_ expected: String) {
            for _ in 0..<4 {
                if payment.exists && payment.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(payment.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertEqual(payment.value as? String, expected)
        }
        revealPayment("Internet")
        payment.tap()
        app.buttons["Unlinked"].firstMatch.tap()
        let chooser = app.navigationBars["Scheduled payment"].firstMatch
        XCTAssertTrue(chooser.waitForNonExistence(timeout: 5))
        revealPayment("Unlinked")
        record(app, "PaymentUnlinked")
        payment.tap()
        let original = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Internet'")).firstMatch
        XCTAssertTrue(original.waitForExistence(timeout: 5))
        original.tap()
        XCTAssertTrue(chooser.waitForNonExistence(timeout: 5))
        revealPayment("Internet")
        record(app, "PaymentRestored")
    }

    @MainActor func testCashSelectionAndLimit() {
        let app = start()
        let chart = app.descendants(matching: .any)["cash.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 12))
        record(app, "Overview")
        let initialChartY = chart.frame.minY
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).tap()
        let clear = app.buttons["cash.clearSelection"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 6))
        record(app, "Chart")
        XCTAssertEqual(chart.frame.minY, initialChartY, accuracy: 1)
        clear.tap()
        app.buttons["Budget"].firstMatch.tap()
        let housing = app.buttons["budget.limit.cat0"].firstMatch
        XCTAssertTrue(housing.waitForExistence(timeout: 8))
        housing.tap()
        XCTAssertTrue(app.buttons["budget.editLimit"].firstMatch.waitForExistence(timeout: 8))
        record(app, "Plan")
        let amount = app.buttons["budget.editAmount"].firstMatch
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        amount.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        record(app, "ChangeAmount")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(amount.waitForExistence(timeout: 6))
    }
}
