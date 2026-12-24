import XCTest

extension XCUIApplication {
    @MainActor func openHousehold() {
        var arguments = launchArguments
        var destination = ""
        if let index = arguments.firstIndex(of: "-destination") {
            destination = arguments[index + 1]
            arguments.removeSubrange(index...index + 1)
        }
        launchArguments = arguments
        launch()
        if destination.isEmpty { return }
        let name = destination == "record" ? "Add Transaction" : destination.capitalized
        let button = buttons[name].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 14))
        button.tap()
    }
}
