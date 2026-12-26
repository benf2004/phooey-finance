import UIKit
import XCTest

@testable import PhooeyBudget

final class CategoryIconTests: XCTestCase {
    func testCatalogAndFont() throws {
        let options = CategoryIcons.options
        XCTAssertEqual(Set(options.map(\.id)).count, 2808 + Ledger.symbols.count)
        XCTAssertEqual(options.first?.id, "cart")
        let font = try XCTUnwrap(UIFont(name: "PhooeyFluent-Regular", size: 20))
        XCTAssertEqual(CTFontGetGlyphCount(font), 2809)
        XCTAssertEqual(CategoryIcons.symbol("house"), "house.fill")
        XCTAssertEqual(CategoryIcons.symbol("access-time-20-filled"), "\u{E000}")
        XCTAssertEqual(CategoryIcons.matching(" FUEL ").first?.id, "gas-pump-20-filled")
        XCTAssertEqual(CategoryIcons.matching("zoom out").first?.id, "zoom-out-20-filled")
        XCTAssertEqual(CategoryIcons.matching("groceries").first?.id, "cart")
        XCTAssertTrue(CategoryIcons.matching("no-such-icon").isEmpty)
    }
}
