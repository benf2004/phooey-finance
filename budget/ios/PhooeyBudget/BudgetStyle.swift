import SwiftUI

extension Color {
    // White SF Symbols need a darker fill than the light-blue text tint in Dark Mode.
    static let budgetAction = Color(
        uiColor: UIColor { traits in
            if traits.accessibilityContrast == .high {
                return UIColor(red: 18 / 255, green: 58 / 255, blue: 156 / 255, alpha: 1)
            }
            return UIColor(red: 32 / 255, green: 86 / 255, blue: 217 / 255, alpha: 1)
        })
    static let budgetCanvas = Color(
        uiColor: UIColor { traits in
            if traits.userInterfaceStyle == .dark { return UIColor(white: 0.055, alpha: 1) }
            return UIColor(red: 248 / 255, green: 247 / 255, blue: 243 / 255, alpha: 1)
        })
    static let budgetCard = Color(uiColor: .secondarySystemGroupedBackground)
    static let budgetInk = Color("PrimaryAmount")
    static let budgetMuted = Color("SupportingText")
    static let budgetNegative = Color("OverBudget")
    static let budgetPositive = Color(
        uiColor: UIColor { traits in
            if traits.userInterfaceStyle == .dark {
                return traits.accessibilityContrast == .high
                    ? UIColor(red: 0.69, green: 1, blue: 0.85, alpha: 1)
                    : UIColor(red: 0.4, green: 0.88, blue: 0.67, alpha: 1)
            }
            return traits.accessibilityContrast == .high
                ? UIColor(red: 0, green: 0.31, blue: 0.18, alpha: 1)
                : UIColor(red: 16 / 255, green: 116 / 255, blue: 82 / 255, alpha: 1)
        })
}

private struct BudgetSurface: ViewModifier {
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceTransparency) private var opaque
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        content.padding(18).background {
            shape.fill(Color.budgetCard)
                .shadow(color: Color.budgetInk.opacity(scheme == .light && !opaque ? 0.045 : 0), radius: 12, y: 4)
            if contrast == .increased { shape.strokeBorder(Color.budgetMuted, lineWidth: 1) }
        }
    }
}

extension View {
    func budgetSurface() -> some View { modifier(BudgetSurface()) }
}
