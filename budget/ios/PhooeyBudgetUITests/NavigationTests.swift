import XCTest

final class NavigationTests: XCTestCase {
    @MainActor func testSampleAndQuickEntry() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-sample"]
        app.launch()
        let plus = app.buttons["Add Transaction"].firstMatch
        XCTAssertTrue(plus.waitForExistence(timeout: 12))
        capture(app, "Home")
        let chart = app.descendants(matching: .any)["cash.chart"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 4))
        chart.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.4)).tap()
        let clear = app.buttons["cash.clearSelection"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 4))
        clear.tap()
        plus.tap()
        let amount = app.textFields["transaction.amount"]
        XCTAssertTrue(amount.waitForExistence(timeout: 5))
        capture(app, "Entry")
        amount.tap()
        amount.typeText("17")
        let payee = app.textFields["transaction.payee"]
        payee.tap()
        payee.typeText("Local Orchard")
        let previous = XCUIDevice.shared.orientation
        defer { XCUIDevice.shared.orientation = previous }
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(payee.waitForExistence(timeout: 5))
        XCTAssertEqual(payee.value as? String, "Local Orchard")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(amount.waitForNonExistence(timeout: 8))
        let label = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Local Orchard"))
            .firstMatch
        XCTAssertTrue(label.waitForExistence(timeout: 5))
    }

    @MainActor func testSampleDestinations() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-sample", "-sampleTab", "insights", "-budgetAppearance", "dark"]
        app.launch()
        XCTAssertTrue(app.navigationBars["Insights"].waitForExistence(timeout: 10))
        let filter = app.buttons["insights.filter"].firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        capture(app, "Insights")
        filter.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["period.choose"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Today"].firstMatch.waitForExistence(timeout: 6))
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Today"].firstMatch.waitForNonExistence(timeout: 6))
    }

    @MainActor func testLargeTextBudget() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = [
            "-sample", "-sampleTab", "budget", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL", "-budgetAppearance", "dark",
        ]
        app.launch()
        let newLimit = app.buttons["budget.newLimit"].firstMatch
        XCTAssertTrue(newLimit.waitForExistence(timeout: 12))
        capture(app, "Large")
        newLimit.tap()
        XCTAssertTrue(app.buttons["limit.categories"].firstMatch.waitForExistence(timeout: 6))
    }
}

extension NavigationTests {
    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor private func sample(_ tab: String) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-sample", "-sampleTab", tab]
        app.launch()
        XCTAssertTrue(app.navigationBars[tab.capitalized].waitForExistence(timeout: 12))
        capture(app, tab.capitalized)
        return app
    }

    @MainActor func testMultipleLimits() {
        let app = sample("budget")
        app.buttons["budget.newLimit"].firstMatch.tap()
        let categories = app.buttons["limit.categories"]
        XCTAssertTrue(categories.waitForExistence(timeout: 6))
        categories.tap()
        let housing = app.buttons["limit.pick.cat0"]
        XCTAssertTrue(housing.waitForExistence(timeout: 6))
        housing.tap()
        app.buttons["limit.pick.cat1"].tap()
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(app.textFields["limit.amount.cat0"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.textFields["limit.amount.rent"].exists)
        XCTAssertTrue(app.textFields["limit.amount.cat1"].exists)
        categories.tap()
        XCTAssertTrue(housing.waitForExistence(timeout: 6))
        app.buttons["limit.pick.cat1"].tap()
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(app.textFields["limit.amount.cat1"].waitForExistence(timeout: 6))
        let save = app.buttons["Save Limits"].firstMatch
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 6))
        capture(app, "Limits")
        save.tap()
        XCTAssertTrue(categories.waitForNonExistence(timeout: 6))
        let housingRow = app.buttons["budget.limit.cat0"].firstMatch
        XCTAssertTrue(housingRow.waitForExistence(timeout: 6))
        housingRow.tap()
        let editLimit = app.buttons["budget.editLimit"].firstMatch
        XCTAssertTrue(editLimit.waitForExistence(timeout: 6))
        XCTAssertTrue(editLimit.isHittable)
        capture(app, "Detail")
    }

    @MainActor func testTransferReview() {
        let app = sample("accounts")
        app.buttons["accounts.transferMatches"].firstMatch.tap()
        let link = app.buttons["transfers.link"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 6))
        capture(app, "Transfers")
        link.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Link' AND identifier != 'transfers.link'"))
            .firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        let manual = app.buttons["Manual"].firstMatch
        if !manual.exists { app.buttons["transfers.filter"].firstMatch.tap() }
        manual.tap()
        let undo = app.buttons["transfers.unlink"].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 6))
        undo.tap()
        let restore = app.buttons.matching(
            NSPredicate(format: "label == 'Unlink' AND identifier != 'transfers.unlink'")
        ).firstMatch
        XCTAssertTrue(restore.waitForExistence(timeout: 5))
        restore.tap()
        XCTAssertTrue(undo.waitForNonExistence(timeout: 6))
    }
}
