import XCTest

final class WidgetLinkTests: XCTestCase {
    @MainActor func testWidgetDestinations() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let link = try XCTUnwrap(URL(string: "phooeybudget://widget/settings"))
        app.launchArguments = ["-signedOut"]
        app.open(link)
        XCTAssertTrue(app.textFields["signInEmail"].waitForExistence(timeout: 12))
        XCTAssertFalse(app.switches["widgets.enable"].exists)
        app.terminate()
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(app.buttons["Household"].firstMatch.waitForExistence(timeout: 12))
        app.open(link)
        let toggle = app.switches["widgets.enable"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "0")
        let control = toggle.switches.firstMatch
        if control.exists { control.tap() } else { toggle.tap() }
        let preview = app.segmentedControls.firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 6))
        preview.buttons["Spending"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'to date'"))
            .firstMatch.waitForExistence(timeout: 5))
        let capture = XCTAttachment(screenshot: app.screenshot())
        capture.name = "Settings"
        capture.lifetime = .keepAlways
        add(capture)
        app.buttons["Done"].firstMatch.tap()
        XCTAssertTrue(toggle.waitForNonExistence(timeout: 6))
        for (path, destination) in [("spending","Insights"), ("balances","Accounts"), ("available","Budget")] {
            app.open(try XCTUnwrap(URL(string: "phooeybudget://widget/" + path)))
            XCTAssertTrue(app.navigationBars[destination].firstMatch.waitForExistence(timeout: 8))
        }
    }
}
