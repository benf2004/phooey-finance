import XCTest

final class SplitEntryTests: XCTestCase {
    @MainActor func testSplitRequiresBalancedCategories() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-destination", "record"]
        app.openHousehold()

        func reveal(_ control: XCUIElement) {
            // The iPad form is much shorter than the display. Move a few rows
            // at a time without inertial scrolling past the first split.
            for _ in 0..<8 {
                if control.exists && control.isHittable { return }
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.57))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.48, dy: 0.39))
                start.press(forDuration: 0.08, thenDragTo: end, withVelocity: 450, thenHoldForDuration: 0.25)
            }
            XCTAssertTrue(control.exists && control.isHittable)
        }
        func enter(_ text: String, in id: String) {
            let field = app.textFields[id].firstMatch
            reveal(field)
            field.tap()
            field.typeText(id == "transaction.payee" ? text + "\n" : text)
            let done = app.buttons["Done"].firstMatch
            if done.exists && done.isHittable { done.tap() }
        }

        XCTAssertTrue(app.textFields["transaction.amount"].waitForExistence(timeout: 12))
        enter("18", in: "transaction.amount")
        enter("Local Outfitters", in: "transaction.payee")
        let save = app.buttons["Save"].firstMatch
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        let split = app.buttons["transaction.split"].firstMatch
        reveal(split)
        split.tap()
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: false, timeout: 5))

        for (index, name) in ["Clothing", "Entertainment"].enumerated() {
            let category = app.buttons["transaction.splitCategory.\(index + 1)"].firstMatch
            reveal(category)
            category.tap()
            let choice = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 5))
            choice.tap()
            XCTAssertTrue(save.waitForExistence(timeout: 5))
            if index == 0 { enter("10", in: "transaction.splitAmount.1") }
        }
        XCTAssertFalse(save.isEnabled)
        let remainder = app.buttons["transaction.remainder.2"].firstMatch
        reveal(remainder)
        remainder.tap()
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        save.tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 8))
    }
}
