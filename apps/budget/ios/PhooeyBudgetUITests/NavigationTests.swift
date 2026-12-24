import XCTest

final class NavigationTests: XCTestCase {
    @MainActor func testAuthenticatedAndQuickEntry() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.openHousehold()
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
        capture(app, "Landscape")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(amount.waitForNonExistence(timeout: 8))
        let label = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Local Orchard"))
            .firstMatch
        XCTAssertTrue(label.waitForExistence(timeout: 5))
    }

    @MainActor func testHomeSpendingDrillDown() {
        continueAfterFailure = false
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.openHousehold()
        XCTAssertTrue(app.buttons["Add Transaction"].firstMatch.waitForExistence(timeout: 12))
        let category = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'home.category.'"))
            .firstMatch
        for _ in 0..<5 {
            if category.exists && category.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(category.isHittable)
        capture(app, "Spending")
        category.tap()
        let report = app.descendants(matching: .any)["report.items"].firstMatch
        XCTAssertTrue(report.waitForExistence(timeout: 6))
        XCTAssertTrue(report.buttons.firstMatch.waitForExistence(timeout: 4))
    }

    @MainActor func testAuthenticatedDestinations() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = ["-destination", "insights", "-budgetAppearance", "dark"]
        app.openHousehold()
        XCTAssertTrue(app.navigationBars["Insights"].waitForExistence(timeout: 10))
        let filter = app.buttons["insights.filter"].firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        capture(app, "Insights")
        filter.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertEqual(app.datePickers.count, 0)
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertFalse(app.buttons["period.choose"].exists)
        let range = app.buttons["insights.range"].firstMatch
        XCTAssertTrue(range.waitForExistence(timeout: 5))
        range.tap()
        capture(app, "Presets")
        for label in ["This Month", "Last Month", "This Quarter", "This Year", "Custom…"] {
            XCTAssertTrue(app.buttons[label].firstMatch.waitForExistence(timeout: 3))
        }
        let lastMonth = app.buttons["Last Month"].firstMatch
        XCTAssertTrue(lastMonth.isHittable)
        lastMonth.tap()
        // Native menus animate closed and update accessibility values asynchronously.
        let lastMonthSelected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Last Month"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [lastMonthSelected], timeout: 6), .completed)
        range.tap()
        app.buttons["Custom…"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Custom Date Range"].waitForExistence(timeout: 5))
        capture(app, "CustomDates")
        app.buttons["Cancel"].firstMatch.tap()
        let cancelled = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Last Month"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [cancelled], timeout: 6), .completed)
        range.tap()
        app.buttons["Custom…"].firstMatch.tap()
        let apply = app.buttons["Apply"].firstMatch
        XCTAssertTrue(apply.waitForExistence(timeout: 5))
        apply.tap()
        let customSelected = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value CONTAINS %@ AND hittable == true", "Custom"), object: range
        )
        XCTAssertEqual(XCTWaiter.wait(for: [customSelected], timeout: 6), .completed)
    }

    @MainActor func testLargeTextInsights() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = [
            "-destination", "insights", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL", "-budgetAppearance", "dark",
        ]
        app.openHousehold()
        let period = app.buttons["insights.range"].firstMatch
        let filter = app.buttons["insights.filter"].firstMatch
        XCTAssertTrue(period.waitForExistence(timeout: 12))
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        XCTAssertLessThanOrEqual(period.frame.maxY, filter.frame.minY)
        capture(app, "LargeInsights")
        filter.tap()
        XCTAssertTrue(app.buttons["Cancel"].firstMatch.waitForExistence(timeout: 6))
    }

    @MainActor func testLargeTextBudget() {
        let app = XCUIApplication()
        XCUIDevice.shared.orientation = .portrait
        app.launchArguments = [
            "-destination", "budget", "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL", "-budgetAppearance", "dark",
        ]
        app.openHousehold()
        let newLimit = app.buttons["budget.newLimit"].firstMatch
        XCTAssertTrue(newLimit.waitForExistence(timeout: 12))
        capture(app, "Large")
        newLimit.tap()
        XCTAssertTrue(app.buttons["limit.categories"].firstMatch.waitForExistence(timeout: 6))
    }
}

extension NavigationTests {
    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let screenshot = name == "Landscape" ? XCUIScreen.main.screenshot() : app.screenshot()
        let image = XCTAttachment(screenshot: screenshot)
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    @MainActor private func authenticated(_ tab: String) -> XCUIApplication {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-destination", tab]
        app.openHousehold()
        XCTAssertTrue(app.navigationBars[tab.capitalized].waitForExistence(timeout: 12))
        capture(app, tab.capitalized)
        return app
    }

    @MainActor func testMultipleLimits() {
        let app = authenticated("budget")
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

    @MainActor func testRegisterEditAndSearch() {
        let app = authenticated("accounts")
        let register = app.buttons["accounts.transactions"].firstMatch
        XCTAssertTrue(register.waitForExistence(timeout: 6))
        register.tap()
        let recent = app.buttons["transactions.row.recent0"].firstMatch
        XCTAssertTrue(recent.waitForExistence(timeout: 8))
        capture(app, "Register")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 6))
        search.tap()
        search.typeText("no-such-payee\n")
        let clear = app.buttons["register.clear"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 5))
        capture(app, "NoResults")
        clear.tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Market House\n")
        XCTAssertTrue(recent.waitForExistence(timeout: 6))
        recent.tap()
        let edit = app.buttons["transaction.edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 7))
        capture(app, "Purchase")
        edit.tap()
        let field = app.textFields["transaction.payee"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 7))
        capture(app, "Edit")
        field.tap()
        field.typeText(" West")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(field.waitForNonExistence(timeout: 8))
        let changed = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@", "West")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout: 6))
    }

    @MainActor func testTransferReview() {
        let app = authenticated("accounts")
        app.buttons["accounts.transferMatches"].firstMatch.tap()
        let link = app.buttons["transfers.link"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 6))
        capture(app, "Transfers")
        link.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Link' AND identifier != 'transfers.link'"))
            .firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        capture(app, "LinkAlert")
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
        capture(app, "UnlinkAlert")
        restore.tap()
        XCTAssertTrue(undo.waitForNonExistence(timeout: 6))
    }
}
