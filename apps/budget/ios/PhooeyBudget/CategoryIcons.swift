import SwiftUI

enum CategoryIcons {
    struct Option: Identifiable {
        let id: String
        let label: String
        let keywords: String
    }

    private struct Search: Decodable {
        let budget: [String]
        let keywords: [String: String]
    }

    private static func resource<T: Decodable>(_ name: String) -> T? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
            let data = try? Data(contentsOf: url)
        else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    private static let names: [String] = resource("CategoryIcons") ?? []
    private static let glyphs = Dictionary(uniqueKeysWithValues: names.enumerated().map {
        ($0.element + "-20-filled", String(UnicodeScalar(0xE000 + $0.offset)!))
    })

    // Existing options use SF Symbols. Fluent IDs are shared with the web app.
    static func symbol(_ id: String) -> String? {
        Ledger.symbols[id] ?? glyphs[id]
    }

    static let options: [Option] = {
        let search: Search = resource("CategorySearch") ?? Search(budget: [], keywords: [:])
        let ids = search.budget + Ledger.symbols.keys.sorted() + names.map { $0 + "-20-filled" }
        var seen = Set<String>()
        return ids.compactMap { id in
            guard seen.insert(id).inserted, symbol(id) != nil else { return nil }
            let name = id.replacingOccurrences(of: "-20-filled", with: "")
            let label = name.replacingOccurrences(of: "-", with: " ").capitalized
            return Option(id: id, label: label, keywords: id + " " + (search.keywords[name] ?? ""))
        }
    }()

    static func matching(_ query: String) -> [Option] {
        let terms = query.lowercased().split { $0.isWhitespace || $0 == "-" }
        guard !terms.isEmpty else { return options }
        let phrase = terms.joined(separator: " ")
        let matches = options.filter { option in terms.allSatisfy { option.keywords.contains($0) } }
        return matches.sorted {
            $0.label.lowercased() == phrase && $1.label.lowercased() != phrase
        }
    }
}

struct LedgerGlyph: View {
    let symbol: String
    let size: CGFloat

    var body: some View {
        if symbol.unicodeScalars.first?.properties.generalCategory == .privateUse {
            Text(verbatim: symbol).font(.custom("PhooeyFluent-Regular", fixedSize: size))
        } else {
            Image(systemName: symbol)
        }
    }
}

struct CategoryIconPicker: View {
    @Binding var selection: String
    @State private var showing = false
    @State private var query = ""

    var body: some View {
        Button {
            query = ""
            showing = true
        } label: {
            HStack {
                Text("Icon")
                Spacer()
                if let symbol = CategoryIcons.symbol(selection) {
                    LedgerGlyph(symbol: symbol, size: 22).accessibilityHidden(true)
                }
                Text(CategoryIcons.options.first { $0.id == selection }?.label ?? "Automatic")
                    .foregroundStyle(.secondary)
                Image(systemName: "chevron.up.chevron.down").font(.footnote)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $showing) {
            NavigationStack {
                let matches = CategoryIcons.matching(query)
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 8) {
                        ForEach(matches) { option in
                            let selected = selection == option.id
                            Button {
                                selection = selected ? "" : option.id
                                showing = false
                            } label: {
                                LedgerGlyph(symbol: CategoryIcons.symbol(option.id) ?? "tag", size: 26)
                                    .font(.title3)
                                    .frame(width: 44, height: 44)
                                    .background(selected ? Color.accentColor.opacity(0.16) : .clear, in: Circle())
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel(option.label)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                        }
                    }.padding()
                }
                .id(query)
                .scrollDismissesKeyboard(.interactively)
                .overlay { if matches.isEmpty { ContentUnavailableView.search(text: query) } }
                .navigationTitle("Category Icon")
                .navigationBarTitleDisplayMode(.inline)
                .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search icons")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showing = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Automatic") {
                            selection = ""
                            showing = false
                        }
                    }
                }
            }
        }
    }
}
