import SwiftUI

/// Work on a copy until Done. Cancelling the picker leaves every amount in the editor intact.
struct LimitCategoryPicker: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size
    @State var draft: LimitDraft
    var apply: (LimitDraft) -> Void
    @State private var search = ""
    @State private var selectedOnly = false
    @State private var issue: String?

    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var visible: [LimitDraft.Choice] {
        draft.choices.filter {
            (!selectedOnly || $0.selected) && (query.isEmpty || $0.label.localizedStandardContains(query))
        }
    }
    private var canCreate: Bool {
        draft.existingRoot.isEmpty && !query.isEmpty && query.count <= 100
            && !draft.catalog.contains { $0.planName.localizedCaseInsensitiveCompare(query) == .orderedSame }
    }

    var body: some View {
        List {
            if draft.catalog.isEmpty {
                Button("Use Starter Categories", systemImage: "square.grid.2x2") {
                    perform { try $0.addStarters(evaluate: store.evaluate) }
                }
            } else if query.isEmpty {
                if size >= .xxLarge {
                    categoryFilter.pickerStyle(.menu)
                } else {
                    categoryFilter.pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                }
            }
            if canCreate {
                Button("Create “\(query)”", systemImage: "plus.circle") {
                    let category: JSON = ["id": .string(newID()), "name": .string(query)]
                    perform { try $0.add(category, evaluate: store.evaluate) }
                    search = ""
                }
            }
            Section {
                ForEach(visible) { option in
                    category(option)
                }
                if visible.isEmpty && !canCreate && !draft.catalog.isEmpty {
                    if selectedOnly {
                        ContentUnavailableView("No Categories Selected", systemImage: "checklist")
                    } else {
                        ContentUnavailableView.search(text: query)
                    }
                }
            } footer: {
                if draft.shared {
                    Text("Selected categories share one limit.")
                } else if !draft.absorbed.isEmpty {
                    Text("Existing limits move under their parent this period.")
                }
            }
        }
        .navigationTitle("Categories").navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(true)
        .searchable(
            text: $search, placement: .navigationBarDrawer(displayMode: .always),
            prompt: draft.existingRoot.isEmpty ? "Search or create a category" : "Search categories"
        )
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: search) { if !query.isEmpty { selectedOnly = false } }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    apply(draft)
                    dismiss()
                }
            }
        }
        .alert("Check Categories", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK") {}
        } message: {
            Text(issue ?? "")
        }
    }

    private var categoryFilter: some View {
        Picker("Show", selection: $selectedOnly) {
            Text("All").tag(false)
            Text("Selected (\(draft.selectedChoices.count))").tag(true)
        }
    }

    private func detail(_ option: LimitDraft.Choice) -> String {
        if option.owner != nil || draft.shared { return option.hint }
        let path = !query.isEmpty || selectedOnly ? option.path.dropLast().joined(separator: " › ") : ""
        let context = option.hint.isEmpty ? path : option.hint
        guard let amount = minorUnits(draft.input(option.id), store.currency), amount >= 0 else { return context }
        let limit = "\(store.money(amount)) limit"
        return context.isEmpty ? limit : "\(limit) · \(context)"
    }

    @ViewBuilder private func category(_ option: LimitDraft.Choice) -> some View {
        let subtitle = detail(option)
        VStack(alignment: .leading, spacing: 4) {
            Button {
                perform { try $0.select(option, evaluate: store.evaluate) }
                if draft.picked.isEmpty { selectedOnly = false }
            } label: {
                HStack(spacing: 10) {
                    if !size.isAccessibilitySize {
                        CategoryIcon(category: option.category, size: 32)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(option.name).foregroundStyle(.primary)
                        if !subtitle.isEmpty {
                            Text(subtitle).font(.footnote).foregroundStyle(Color("SupportingText"))
                        }
                    }
                    Spacer()
                    Image(
                        systemName: option.selected
                            ? "checkmark.circle.fill" : option.selectable ? "circle" : "lock.fill"
                    )
                    .font(.title3).foregroundStyle(option.selected ? Color.accentColor : .secondary)
                    .accessibilityHidden(true)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(!option.selectable)
            .accessibilityLabel(option.label).accessibilityValue(subtitle)
            .accessibilityAddTraits(option.selected ? [.isSelected] : [])
            .accessibilityIdentifier("limit.pick.\(option.id)")
            if !draft.shared && option.selected && !draft.children(of: option.id).isEmpty {
                Button("Select All Subcategories") {
                    perform { try $0.selectAll(in: option.id, evaluate: store.evaluate) }
                    search = ""
                }
                .buttonStyle(.borderless).font(.subheadline).frame(minHeight: 44)
                .accessibilityLabel("Select all subcategories of \(option.name)")
            }
        }.padding(
            .leading,
            query.isEmpty && !selectedOnly && !size.isAccessibilitySize ? CGFloat(option.ancestors.count) * 16 : 0)
    }

    private func perform(_ change: (inout LimitDraft) throws -> Void) {
        do {
            var copy = draft
            try change(&copy)
            draft = copy
        } catch { issue = error.localizedDescription }
    }
}
