import SwiftUI

enum Ledger {
    static let symbols: [String: String] = [
        "house": "house.fill", "utensils": "fork.knife", "cart": "cart.fill", "coffee": "cup.and.saucer.fill",
        "car": "car.fill", "zap": "bolt.fill", "heart": "heart.fill", "shirt": "tshirt.fill",
        "film": "film.fill", "plane": "airplane", "gift": "gift.fill", "money": "banknote.fill",
        "paw": "pawprint.fill", "work": "briefcase.fill", "book": "book.fill", "shopping": "bag.fill",
        "garden": "leaf.fill", "education": "graduationcap.fill", "baby": "figure.child",
        "bus": "bus.fill", "bike": "bicycle", "gym": "dumbbell.fill", "music": "music.note",
        "savings": "building.columns.fill", "phone": "iphone", "other": "circle.dotted",
    ]
    static let inferred = [
        "rent": "house", "housing": "house", "groceries": "cart", "food": "utensils", "dining out": "coffee",
        "transport": "car", "utilities": "zap", "health": "heart", "clothing": "shirt", "personal": "shirt",
        "entertainment": "film", "travel": "plane", "gifts": "gift", "salary": "money",
    ]
    static let kinds = ["cash": "Cash", "credit": "Credit card", "asset": "Other asset", "loan": "Loan"]
    static let accountSymbols = [
        "cash": "wallet.bifold.fill", "credit": "creditcard.fill", "asset": "building.columns.fill", "loan": "percent",
    ]
    static let accountColors: [String: Color] = ["cash": .blue, "credit": .purple, "asset": .teal, "loan": .orange]
    static func splitTags(_ value: String) -> [String] {
        var seen = Set<String>()
        return value.components(separatedBy: ",").map(\.ledgerTrim).filter {
            !$0.isEmpty && seen.insert($0.lowercased()).inserted
        }
    }
    static func color(_ hex: String) -> Color? {
        guard hex.count == 7, let rgb = Int(hex.dropFirst(), radix: 16) else { return nil }
        return Color(red: Double(rgb >> 16) / 255, green: Double(rgb >> 8 & 255) / 255, blue: Double(rgb & 255) / 255)
    }
    static func hex(_ color: Color) -> String {
        var r: CGFloat = 0
        var g: CGFloat = 0
        var b: CGFloat = 0
        var a: CGFloat = 0
        UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
        return "#" + [r, g, b].map { String(format: "%02X", Int((min(1, max(0, $0)) * 255).rounded())) }.joined()
    }
}

extension String {
    var ledgerTrim: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct LedgerSymbol: View {
    var icon: String
    var color: Color
    var initials = ""
    @Environment(\.colorSchemeContrast) private var contrast
    @ScaledMetric private var size = 36.0
    var body: some View {
        Group {
            if initials.isEmpty {
                LedgerGlyph(symbol: icon, size: size * 0.56).font(.body.weight(.medium))
            } else {
                Text(initials.prefix(3)).font(.caption.bold()).lineLimit(1).minimumScaleFactor(0.6)
            }
        }
        .frame(width: size, height: size)
        .foregroundStyle(contrast == .increased ? Color.primary : color)
        .background(color.opacity(0.12), in: RoundedRectangle(cornerRadius: size * 0.31))
        .accessibilityHidden(true)
    }
}

struct LedgerFieldLabel: View {
    let title: String
    var symbol: String = ""
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        HStack(spacing: 10) {
            if !symbol.isEmpty && !size.isAccessibilitySize {
                Image(systemName: symbol)
                    .font(.body)
                    .foregroundStyle(Color.budgetMuted)
                    .frame(width: 22)
                    .accessibilityHidden(true)
            }
            Text(title).foregroundStyle(Color.budgetInk)
        }
    }
}

struct LedgerField: View {
    @Environment(\.dynamicTypeSize) private var size
    let title: String
    @Binding var value: String
    var hint = ""
    var keyboard: UIKeyboardType = .default
    var symbol: String
    init(
        _ title: String, _ value: Binding<String>, hint: String = "", keyboard: UIKeyboardType = .default,
        symbol: String = ""
    ) {
        self.title = title
        _value = value
        self.hint = hint
        self.keyboard = keyboard
        self.symbol = symbol
    }
    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: 8))
        layout {
            LedgerFieldLabel(title: title, symbol: symbol)
                .layoutPriority(1)
            TextField(title, text: $value, prompt: Text(hint).foregroundColor(Color.budgetMuted))
                .multilineTextAlignment(size >= .xxLarge ? .leading : .trailing)
                .frame(minWidth: 44, minHeight: 44)
                .keyboardType(keyboard)
                .autocorrectionDisabled()
                .textInputAutocapitalization(keyboard == .URL ? .never : .sentences)
        }
    }
}

struct LedgerOption: Identifiable {
    let id: String
    let title: String
    var subtitle = ""
    var icon = ""
    var tint = Color.accentColor
    init(_ id: String, _ title: String, _ subtitle: String = "", icon: String = "", tint: Color = .accentColor) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.icon = icon
        self.tint = tint
    }
}

struct LedgerChooser: View {
    @Environment(\.dynamicTypeSize) private var size
    var title: String
    @Binding var selection: String
    var choices: [LedgerOption]
    var empty = "None"
    var allowEmpty = true
    var symbol = ""
    var create: ((String) -> Void)?
    @State private var showing = false
    @State private var search = ""
    private var visible: [LedgerOption] {
        guard !search.isEmpty else { return choices }
        return choices.filter { ($0.title + " " + $0.subtitle).localizedCaseInsensitiveContains(search) }
    }
    var body: some View {
        let selected = choices.first { $0.id == selection }?.title ?? (selection.isEmpty ? empty : "Unavailable")
        let stacked = size >= .xxLarge
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(spacing: 10))
        Button {
            search = ""
            showing = true
        } label: {
            layout {
                LedgerFieldLabel(title: title, symbol: symbol)
                    .layoutPriority(1)
                HStack(spacing: 7) {
                    Text(selected)
                        .foregroundStyle(selection.isEmpty ? Color.budgetMuted : Color.budgetInk)
                        .multilineTextAlignment(stacked ? .leading : .trailing)
                        .frame(maxWidth: .infinity, alignment: stacked ? .leading : .trailing)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.footnote.weight(.semibold)).foregroundStyle(Color.budgetMuted)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityValue(selected)
        .sheet(isPresented: $showing) {
            NavigationStack {
                List {
                    if allowEmpty && search.isEmpty { option(LedgerOption("", empty)) }
                    if let create, !search.ledgerTrim.isEmpty,
                        !choices.contains(where: { $0.title.lowercased() == search.ledgerTrim.lowercased() })
                    {
                        Button {
                            create(search.ledgerTrim)
                            showing = false
                        } label: {
                            Label("Add “\(search.ledgerTrim)”", systemImage: "plus.circle.fill")
                        }
                    }
                    ForEach(visible) { option($0) }
                }
                .overlay {
                    if visible.isEmpty && create == nil && !search.isEmpty {
                        ContentUnavailableView.search(text: search)
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Color.budgetCanvas)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always))
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showing = false } }
                }
            }
        }
    }
    private func option(_ choice: LedgerOption) -> some View {
        Button {
            selection = choice.id
            showing = false
        } label: {
            HStack(spacing: 12) {
                if !choice.icon.isEmpty { LedgerSymbol(icon: choice.icon, color: choice.tint) }
                VStack(alignment: .leading) {
                    Text(choice.title)
                    if !choice.subtitle.isEmpty {
                        Text(choice.subtitle).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if selection == choice.id { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == choice.id ? .isSelected : [])
    }
}

extension JSON {
    var ledgerText: String { array.map(\.string).joined(separator: ", ") }
    var ledgerType: String {
        self["type"].string == "expense" && self["amount"].int > 0 ? "refund" : self["type"].string
    }
    var bankEntry: Bool {
        !self["providerId"].string.isEmpty || self["source"].string == "simplefin"
    }
    var ledgerOption: LedgerOption {
        let kind = self["kind"].string
        return LedgerOption(
            id, self["name"].string, self["currency"].string,
            icon: Ledger.accountSymbols[kind] ?? "wallet.bifold.fill",
            tint: Ledger.accountColors[kind] ?? .accentColor)
    }
    mutating func ledgerSet(_ key: String, _ text: String) {
        if text.ledgerTrim.isEmpty { remove(key) } else { self[key] = .string(text.ledgerTrim) }
    }
    func parent(on date: String) -> String {
        let moves = self["moves"].array
        guard !moves.isEmpty else { return self["parentId"].string }
        return moves.last(where: { $0["from"].string <= date })?["parentId"].string ?? ""
    }
}

extension Ledger {
    static func categories(_ list: [JSON], date: String, except: String = "") -> [LedgerOption] {
        var byID = [String: JSON]()
        for c in list { byID[c.id] = c }
        return list.compactMap { category -> LedgerOption? in
            guard !category["archived"].bool && category.id != except else { return nil }
            let name = category["name"].string
            var path = [String]()
            var current = category
            var symbol = category["icon"].string
            var color = category["color"].string
            for _ in 0..<2 {
                guard let parent = byID[current.parent(on: date)] else { break }
                if parent.id == except { return nil }
                path.insert(parent["name"].string, at: 0)
                current = parent
                if symbol.isEmpty { symbol = parent["icon"].string }
                if color.isEmpty { color = parent["color"].string }
            }
            let icon = CategoryIcons.symbol(symbol.isEmpty ? inferred[name.lowercased()] ?? "other" : symbol) ?? "tag.fill"
            return LedgerOption(
                category.id, name, path.joined(separator: " › "), icon: icon, tint: Ledger.color(color) ?? .accentColor)
        }.sorted { ($0.subtitle + $0.title).localizedStandardCompare($1.subtitle + $1.title) == .orderedAscending }
    }
    static let currencies: [LedgerOption] = Locale.Currency.isoCurrencies.map {
        LedgerOption($0.identifier, $0.identifier, Locale.current.localizedString(forCurrencyCode: $0.identifier) ?? "")
    }.sorted { $0.id < $1.id }
    static func amount(_ value: String, currency: String, signed: Bool = false) throws -> Int {
        guard let units = minorUnits(value.ledgerTrim, currency),
            (-1_000_000_000_000...1_000_000_000_000).contains(units),
            signed || units > 0
        else {
            throw BudgetFailure(
                signed ? "Enter a valid amount in \(currency)." : "Enter a positive amount in \(currency).")
        }
        return units
    }
}

extension Binding where Value == JSON {
    func ledgerString(_ key: String) -> Binding<String> {
        Binding<String>(
            get: { wrappedValue[key].string },
            set: {
                if $0.isEmpty { wrappedValue.remove(key) } else { wrappedValue[key] = .string($0) }
            })
    }
    func ledgerBool(_ key: String) -> Binding<Bool> {
        Binding<Bool>(get: { wrappedValue[key].bool }, set: { wrappedValue[key] = .bool($0) })
    }
    func ledgerDate(_ key: String, fallback: String) -> Binding<Date> {
        Binding<Date>(
            get: {
                dayDate(wrappedValue[key].string.isEmpty ? fallback : wrappedValue[key].string)
            }, set: { wrappedValue[key] = .string(isoDay($0)) })
    }
}

struct LedgerForm<Content: View>: View {
    @Environment(\.verticalSizeClass) private var height
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var saving = false
    @State private var originalRevision: JSON?
    let title: String
    var label = "Save"
    var disabled = false
    var onlineOnly = true
    var checkRevision = true
    var keyboardDone = false
    private var stale: Bool {
        checkRevision && !saving && originalRevision != nil && originalRevision != store.data["revision"]
    }
    let action: @MainActor () async throws -> Void
    @ViewBuilder let content: () -> Content
    var body: some View {
        NavigationStack {
            Form {
                if stale {
                    Section {
                        Label(
                            "Budget changed. Reopen to review the latest values.",
                            systemImage: "exclamationmark.triangle")
                    }
                } else if onlineOnly && !store.online {
                    Section { Label("Reconnect to save changes.", systemImage: "wifi.slash") }
                }
                content()
            }
            .onAppear { if originalRevision == nil { originalRevision = store.data["revision"] } }
            .scrollContentBackground(.hidden)
            .background(Color.budgetCanvas)
            .listSectionSpacing(16)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Color.budgetCanvas, for: .navigationBar)
            .toolbarBackground(height == .compact ? .visible : .automatic, for: .navigationBar)
            .toolbar {
                if keyboardDone {
                    ToolbarItem(placement: .keyboard) {
                        Button("Done") {
                            UIApplication.shared.sendAction(
                                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        }
                    }
                }
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(label) {
                        saving = true
                        Task {
                            do {
                                try await action()
                                dismiss()
                            } catch { self.error = error.localizedDescription }
                            saving = false
                        }
                    }
                    .disabled(
                        disabled || stale || saving || store.busy || !store.canEdit || (onlineOnly && !store.online))
                }
            }
            .disabled(saving)
            .ledgerError($error)
        }
        .interactiveDismissDisabled(saving)
    }
}

extension View {
    func ledgerError(_ error: Binding<String?>) -> some View {
        alert(
            "Couldn’t Save",
            isPresented: Binding(
                get: { error.wrappedValue != nil },
                set: {
                    if !$0 { error.wrappedValue = nil }
                })
        ) {
            Button("OK") { error.wrappedValue = nil }
        } message: {
            Text(error.wrappedValue ?? "")
        }
    }
}
