import SwiftUI

struct OrganizeScreen: View {
    @Environment(BudgetStore.self) private var store
    var body: some View {
        List {
            Section {
                NavigationLink {
                    CategoryLibrary()
                } label: {
                    Label("Categories", systemImage: "square.grid.2x2.fill")
                }
                .badge(store.data["categories"].array.filter { !$0["archived"].bool }.count)
                NavigationLink {
                    PayeeLibrary()
                } label: {
                    Label("Payees", systemImage: "storefront.fill")
                }
                NavigationLink {
                    RuleLibrary()
                } label: {
                    Label("Rules", systemImage: "wand.and.stars")
                }
                .badge(store.data["rules"].array.count)
                NavigationLink {
                    TagLibrary()
                } label: {
                    Label("Tags", systemImage: "tag.fill")
                }
            }
            Section("Transactions") {
                NavigationLink {
                    TransactionTemplates()
                } label: {
                    Label("Templates", systemImage: "doc.on.doc")
                }
                NavigationLink {
                    EditHistory()
                } label: {
                    Label("Edit History", systemImage: "clock.arrow.circlepath")
                }
                NavigationLink {
                    TransactionTrash()
                } label: {
                    Label("Trash", systemImage: "trash")
                }
            }
        }.navigationTitle("Organize")
    }
}

private struct CategoryLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var search = ""
    @State private var error: String?
    private var date: String { store.result["period"]["start"].string }
    private var ordered: [JSON] {
        let list = store.data["categories"].array.sorted {
            ($0["position"].isNull ? Int.max : $0["position"].int)
                < ($1["position"].isNull ? Int.max : $1["position"].int)
        }
        let lookup = Dictionary(grouping: list) { $0.parent(on: date) }
        var result = [JSON]()
        for parent in lookup[""] ?? [] {
            result.append(parent)
            for child in lookup[parent.id] ?? [] {
                result.append(child)
                result.append(contentsOf: lookup[child.id] ?? [])
            }
        }
        return result.count == list.count ? result : list
    }
    var body: some View {
        let list = ordered
        let visible = list.filter { search.isEmpty || $0["name"].string.localizedCaseInsensitiveContains(search) }
        List {
            Section {
                ForEach(visible) { category in
                    let parent = store.category(category.parent(on: date))
                    let indent = parent.id.isEmpty ? 0 : parent.parent(on: date).isEmpty ? 1 : 2
                    Button {
                        selected = category
                    } label: {
                        HStack(spacing: 12) {
                            CategoryIcon(category: category, size: 32)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(category["name"].string)
                                if category["archived"].bool {
                                    Text("Archived").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.medium)).foregroundStyle(.tertiary)
                        }
                        .padding(.leading, CGFloat(indent * 18))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                .onMove(
                    perform: canReorder
                        ? { from, to in
                            var order = list.map { $0["id"] }
                            order.move(fromOffsets: from, toOffset: to)
                            Task {
                                do { try await store.save(["kind": "orderCategories", "ids": .array(order)]) } catch {
                                    self.error = error.localizedDescription
                                }
                            }
                        } : nil)
            } footer: {
                Text(
                    "Hierarchy as of \(dayLabel(date)). Reorder categories within a group or open one to change its parent."
                )
            }
        }
        .navigationTitle("Categories")
        .searchable(text: $search)
        .toolbar {
            if canReorder { EditButton() }
            if store.canEdit && store.online {
                Button("Add Category", systemImage: "plus") { selected = ["id": .string(newID())] }
            }
        }
        .sheet(item: $selected) { CategoryEditor(initial: $0, start: date) }
        .ledgerError($error)
    }
    private var canReorder: Bool { search.isEmpty && store.online && store.canEdit && !store.busy }
}

private struct CategoryEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var item: JSON
    @State private var tags: String
    @State private var period: String
    @State private var replacement = ""
    @State private var confirming = false
    @State private var error: String?
    init(initial: JSON, start: String) {
        self.initial = initial
        var value = initial
        value.ledgerSet("parentId", initial.parent(on: start))
        _item = State(initialValue: value)
        _tags = State(initialValue: value["defaultTags"].ledgerText)
        _period = State(initialValue: start)
    }
    private var existing: Bool { !initial["name"].string.isEmpty }
    private var choices: [LedgerOption] {
        Ledger.categories(store.data["categories"].array, date: period, except: item.id)
    }
    private var canEdit: Bool { store.canEdit && store.online }
    var body: some View {
        LedgerForm(
            title: existing ? "Category" : "Add Category", disabled: item["name"].string.ledgerTrim.isEmpty,
            action: {
                var value = item
                value["defaultTags"] = .array(Ledger.splitTags(tags).map(JSON.string))
                try await store.save(["kind": "category", "value": value, "effective": .string(period)])
            }
        ) {
            Section {
                HStack {
                    CategoryIcon(category: item)
                    TextField("Name", text: $item.ledgerString("name"))
                }
                LedgerChooser(
                    title: "Parent", selection: $item.ledgerString("parentId"), choices: choices, empty: "Top level")
                if existing {
                    DatePicker(
                        "Effective period",
                        selection: Binding(
                            get: { dayDate(period) },
                            set: { date in
                                do {
                                    let oldParent = initial.parent(on: period)
                                    period = try store.evaluate("periodAt", [store.data, .string(isoDay(date))])[
                                        "start"
                                    ].string
                                    if item["parentId"].string == oldParent {
                                        item.ledgerSet("parentId", initial.parent(on: period))
                                    }
                                } catch { self.error = error.localizedDescription }
                            }), displayedComponents: .date)
                }
                LedgerField("Default tags", $tags, hint: "Separate with commas")
            } footer: {
                if existing { Text("A change of parent starts on the first day of the selected period.") }
            }.disabled(!canEdit)
            Section("Appearance") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 10) {
                    ForEach(Ledger.symbols.keys.sorted(), id: \.self) { key in
                        Button {
                            if item["icon"].string == key { item.remove("icon") } else { item["icon"] = .string(key) }
                        } label: {
                            Image(systemName: Ledger.symbols[key] ?? "tag")
                                .font(.title3)
                                .frame(width: 44, height: 44)
                                .background(
                                    item["icon"].string == key ? Color.accentColor.opacity(0.16) : Color.clear,
                                    in: Circle())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(key.capitalized)
                        .accessibilityAddTraits(item["icon"].string == key ? .isSelected : [])
                    }
                }
                ColorPicker(
                    "Color",
                    selection: Binding(
                        get: { Ledger.color(item["color"].string) ?? .blue },
                        set: { item["color"] = .string(Ledger.hex($0)) }), supportsOpacity: false)
                Button("Reset Appearance") {
                    item.remove("icon")
                    item.remove("color")
                }
            }.disabled(!canEdit)
            if existing && canEdit {
                Section {
                    Toggle("Archive Category", isOn: $item.ledgerBool("archived"))
                    DisclosureGroup("Replace Category") {
                        LedgerChooser(title: "Move to", selection: $replacement, choices: choices, empty: "Choose")
                        Button("Replace and Archive", role: .destructive) { confirming = true }.disabled(
                            replacement.isEmpty)
                    }
                } footer: {
                    Text("Replacing a category moves its past purchases and related rules to the replacement.")
                }
            }
        }
        .confirmationDialog(
            "Replace \(initial["name"].string) and archive it?", isPresented: $confirming, titleVisibility: .visible
        ) {
            Button("Replace and Archive", role: .destructive) {
                Task {
                    do {
                        try await store.save([
                            "kind": "removeCategory", "id": initial["id"], "replace": .string(replacement),
                        ])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("This changes existing records and can’t be undone.")
        }
        .ledgerError($error)
    }
}

private struct PayeeLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var search = ""
    private var records: [JSON] {
        store.data["payees"].array.sorted {
            $0["name"].string.localizedStandardCompare($1["name"].string) == .orderedAscending
        }
    }
    private var unsaved: [String] {
        var known = Set(records.map { $0["name"].string.lowercased() })
        return store.data["transactions"].array.compactMap { row in
            let name = row["payee"].string
            guard row["type"].string != "transfer", row["payeeId"].isNull,
                known.insert(name.lowercased()).inserted, matches(name)
            else { return nil }
            return name
        }.sorted()
    }
    private func matches(_ name: String) -> Bool { search.isEmpty || name.localizedCaseInsensitiveContains(search) }
    var body: some View {
        let other = unsaved
        List {
            Section("Saved") {
                ForEach(records.filter { matches($0["name"].string + " " + $0["aliases"].ledgerText) }) { item in
                    Button {
                        selected = item
                    } label: {
                        HStack(spacing: 12) {
                            LedgerSymbol(
                                icon: "storefront", color: .indigo,
                                initials: String(item["name"].string.prefix(1)).uppercased())
                            VStack(alignment: .leading) {
                                Text(item["name"].string)
                                if !item["aliases"].array.isEmpty {
                                    Text(item["aliases"].ledgerText).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
            if !other.isEmpty {
                Section("From transactions") {
                    ForEach(other, id: \.self) { name in
                        Button(name) { selected = ["id": .string(newID()), "name": .string(name), "observed": true] }
                            .foregroundStyle(.primary)
                    }
                }
            }
        }
        .navigationTitle("Payees")
        .searchable(text: $search)
        .toolbar {
            if store.online && store.canEdit {
                Button("Add Payee", systemImage: "plus") { selected = ["id": .string(newID())] }
            }
        }
        .sheet(item: $selected) { PayeeEditor(initial: $0) }
    }
}

private struct PayeeEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var item: JSON
    @State private var aliases: String
    @State private var tags: String
    @State private var destination = ""
    @State private var confirming = false
    @State private var error: String?
    init(initial: JSON) {
        self.initial = initial
        _item = State(initialValue: initial)
        _aliases = State(initialValue: initial["aliases"].ledgerText)
        _tags = State(initialValue: initial["tags"].ledgerText)
    }
    private var existing: Bool { !initial["observed"].bool && !initial["name"].string.isEmpty }
    private var history: [JSON] {
        store.data["transactions"].array.filter {
            $0["payeeId"].string == initial.id || $0["payee"].string.lowercased() == initial["name"].string.lowercased()
        }.sorted { $0["date"].string > $1["date"].string }
    }
    var body: some View {
        LedgerForm(
            title: existing ? "Payee" : "Add Payee", disabled: item["name"].string.ledgerTrim.isEmpty,
            action: {
                var value = item
                value.remove("observed")
                let extra =
                    initial["observed"].bool && initial["name"] != value["name"] ? ", " + initial["name"].string : ""
                value["aliases"] = .array(Ledger.splitTags(aliases + extra).map(JSON.string))
                value["tags"] = .array(Ledger.splitTags(tags).map(JSON.string))
                try await store.save(["kind": "payee", "value": value])
            }
        ) {
            Section {
                TextField("Name", text: $item.ledgerString("name"))
                LedgerChooser(
                    title: "Default category", selection: $item.ledgerString("categoryId"),
                    choices: Ledger.categories(store.data["categories"].array, date: store.today))
                LedgerField("Bank aliases", $aliases, hint: "Separate with commas")
                LedgerField("Default tags", $tags, hint: "Separate with commas")
                LedgerField("Location", $item.ledgerString("location"))
                LedgerField("Logo URL", $item.ledgerString("logo"), hint: "https://", keyboard: .URL)
            } footer: {
                Text("Saving updates earlier transactions that match this name or its aliases.")
            }
            .disabled(!store.online || !store.canEdit)
            let entries = history
            if !entries.isEmpty {
                Section("Recent activity") {
                    ForEach(entries.prefix(4)) { TransactionRow(entry: $0) }
                    NavigationLink("All Transactions (\(entries.count))") {
                        List(entries) { t in
                            NavigationLink {
                                TransactionDetail(entry: t)
                            } label: {
                                TransactionRow(entry: t)
                            }
                        }
                        .navigationTitle(initial["name"].string)
                    }
                }
            }
            if existing && store.online && store.canEdit && store.data["payees"].array.count > 1 {
                Section {
                    DisclosureGroup("Merge Payees") {
                        LedgerChooser(
                            title: "Merge into", selection: $destination,
                            choices: store.data["payees"].array.filter { $0.id != item.id }.map {
                                LedgerOption($0.id, $0["name"].string)
                            }, empty: "Choose")
                        Button("Merge Payees", role: .destructive) { confirming = true }.disabled(destination.isEmpty)
                    }
                }
            }
        }
        .confirmationDialog(
            "Merge \(initial["name"].string) into the selected payee?", isPresented: $confirming,
            titleVisibility: .visible
        ) {
            Button("Merge", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "mergePayees", "from": initial["id"], "to": .string(destination)])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("This updates existing transactions and can’t be undone.")
        }
        .ledgerError($error)
    }
}

private struct TagLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var search = ""
    private var list: [JSON] {
        let saved = store.data["tags"].array
        var keys = Set(saved.map { $0["name"].string.lowercased() })
        let rows = store.data["transactions"].array
        let observed =
            (rows + rows.flatMap { $0["splits"].array } + store.data["rules"].array + store.data["payees"].array)
            .flatMap { $0["tags"].array }
        let defaults = store.data["categories"].array.flatMap { $0["defaultTags"].array }
        let extra: [JSON] = (observed + defaults).compactMap { tag in
            guard keys.insert(tag.string.lowercased()).inserted else { return nil }
            return ["id": tag, "name": tag, "observed": true]
        }
        return (saved + extra).filter { search.isEmpty || $0["name"].string.localizedCaseInsensitiveContains(search) }
            .sorted { $0["name"].string.localizedStandardCompare($1["name"].string) == .orderedAscending }
    }
    var body: some View {
        List(list) { row in
            Button {
                selected = row["observed"].bool ? ["id": .string(newID()), "name": row["name"]] : row
            } label: {
                Label {
                    VStack(alignment: .leading) {
                        Text(row["name"].string)
                        if !row["reminder"].isNull {
                            Text(dayLabel(row["reminder"].string)).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                } icon: {
                    Image(systemName: "tag.fill").foregroundStyle(Color.accentColor)
                }
            }.buttonStyle(.plain).disabled(!store.online || !store.canEdit)
        }
        .navigationTitle("Tags")
        .searchable(text: $search)
        .toolbar {
            if store.canEdit && store.online {
                Button("Add Tag", systemImage: "plus") { selected = ["id": .string(newID())] }
            }
        }
        .sheet(item: $selected) { TagEditor(initial: $0) }
    }
}

private struct TagEditor: View {
    @Environment(BudgetStore.self) private var store
    @State private var item: JSON
    init(initial: JSON) { _item = State(initialValue: initial) }
    var body: some View {
        LedgerForm(
            title: "Tag", disabled: item["name"].string.ledgerTrim.isEmpty,
            action: {
                try await store.save(["kind": "tag", "value": item])
            }
        ) {
            TextField("Name", text: $item.ledgerString("name"))
            Toggle(
                "Reminder",
                isOn: Binding(
                    get: { !item["reminder"].isNull },
                    set: {
                        if $0 { item["reminder"] = .string(store.today) } else { item.remove("reminder") }
                    }))
            if !item["reminder"].isNull {
                DatePicker(
                    "Date", selection: $item.ledgerDate("reminder", fallback: store.today), displayedComponents: .date)
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct RuleLibrary: View {
    @Environment(BudgetStore.self) private var store
    @State private var selected: JSON?
    @State private var preview: JSON?
    @State private var search = ""
    @State private var error: String?
    private var editable: Bool { store.online && store.canEdit && !store.busy }
    private var ordered: [JSON] {
        store.data["rules"].array.sorted {
            ($0["priority"].isNull ? Int.max : $0["priority"].int)
                < ($1["priority"].isNull ? Int.max : $1["priority"].int)
        }
    }
    private func summary(_ rule: JSON) -> String {
        let options = ["match", "merchant", "noteMatch", "type", "source", "groupId"]
        var parts = options.map { rule[$0].string }.filter { !$0.isEmpty }
        if !rule["accountId"].isNull { parts.append(store.account(rule["accountId"].string)["name"].string) }
        if !rule["day"].isNull { parts.append("Day \(rule["day"].int)") }
        if !rule["minAmount"].isNull { parts.append("From " + store.money(rule["minAmount"].int)) }
        if !rule["maxAmount"].isNull { parts.append("Up to " + store.money(rule["maxAmount"].int)) }
        return parts.joined(separator: " · ")
    }
    private func effects(_ rule: JSON) -> String {
        var parts = [
            store.category(rule["categoryId"].string)["name"].string, rule["setPayee"].string, rule["setNote"].string,
            rule["tags"].ledgerText,
        ]
        if !rule["exclude"].isNull { parts.append(rule["exclude"].bool ? "Exclude" : "Include") }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }
    var body: some View {
        let rules = ordered
        let visible = rules.filter {
            search.isEmpty || (summary($0) + " " + effects($0)).localizedCaseInsensitiveContains(search)
        }
        List {
            Section {
                ForEach(visible) { rule in
                    HStack {
                        Button {
                            selected = rule
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                if rule["paused"].bool { Label("Paused", systemImage: "pause.circle").font(.caption) }
                                Text(summary(rule)).fontWeight(.medium)
                                Label(effects(rule), systemImage: "arrow.turn.down.right").font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Menu {
                            Button("Preview Matches", systemImage: "eye") { preview = rule }
                            if editable {
                                Button(
                                    rule["paused"].bool ? "Resume" : "Pause",
                                    systemImage: rule["paused"].bool ? "play" : "pause"
                                ) {
                                    var value = rule
                                    value["paused"] = .bool(!rule["paused"].bool)
                                    save(["kind": "rule", "value": value])
                                }
                                Button("Move Up", systemImage: "arrow.up") {
                                    save(["kind": "moveRule", "id": rule["id"], "direction": -1])
                                }
                                .disabled(rule.id == rules.first?.id)
                                Button("Move Down", systemImage: "arrow.down") {
                                    save(["kind": "moveRule", "id": rule["id"], "direction": 1])
                                }
                                .disabled(rule.id == rules.last?.id)
                            }
                        } label: {
                            Label("Rule Options", systemImage: "ellipsis.circle").labelStyle(.iconOnly).frame(
                                width: 44, height: 44)
                        }
                    }
                }
            } footer: {
                Text(
                    "The first matching rule applies to a new transaction. Preview a rule to apply it to earlier purchases."
                )
            }
            NavigationLink {
                EditHistory()
            } label: {
                Label("Edit History", systemImage: "clock.arrow.circlepath")
            }
        }
        .navigationTitle("Rules")
        .searchable(text: $search)
        .toolbar {
            if editable { Button("Add Rule", systemImage: "plus") { selected = ["id": .string(newID())] } }
        }
        .sheet(item: $selected) { RuleEditor(initial: $0) }
        .sheet(item: $preview) { RulePreview(rule: $0) }
        .ledgerError($error)
    }
    private func save(_ action: JSON) {
        Task {
            do { try await store.save(action) } catch { self.error = error.localizedDescription }
        }
    }
}

private struct RuleEditor: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var item: JSON
    @State private var tags: String
    @State private var minimum = ""
    @State private var maximum = ""
    @State private var day: String
    @State private var deleting = false
    @State private var error: String?
    init(initial: JSON) {
        _item = State(initialValue: initial)
        _tags = State(initialValue: initial["tags"].ledgerText)
        _day = State(initialValue: initial["day"].isNull ? "" : String(initial["day"].int))
    }
    private var existing: Bool { store.data["rules"].array.contains { $0.id == item.id } }
    private var unit: String {
        let account = store.account(item["accountId"].string)
        return account.id.isEmpty ? store.currency : account["currency"].string
    }
    var body: some View {
        LedgerForm(title: existing ? "Rule" : "Add Rule", action: save) {
            Group {
                conditions
                effects
                Toggle("Paused", isOn: $item.ledgerBool("paused"))
                if existing { Button("Delete Rule", role: .destructive) { deleting = true } }
            }.disabled(!store.canEdit || !store.online)
        }
        .onAppear {
            if !item["minAmount"].isNull { minimum = moneyText(item["minAmount"].int, unit) }
            if !item["maxAmount"].isNull { maximum = moneyText(item["maxAmount"].int, unit) }
        }
        .confirmationDialog("Delete this rule?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete Rule", role: .destructive) {
                Task {
                    do {
                        try await store.save(["kind": "delete", "entity": "rule", "id": item["id"]])
                        dismiss()
                    } catch { self.error = error.localizedDescription }
                }
            }
        } message: {
            Text("Existing transactions will keep their changes.")
        }
        .ledgerError($error)
    }
    private var conditions: some View {
        Section("Match all conditions") {
            LedgerField("Payee contains", $item.ledgerString("match"))
            LedgerField("Bank name contains", $item.ledgerString("merchant"))
            LedgerField("Note contains", $item.ledgerString("noteMatch"))
            LedgerChooser(
                title: "Account", selection: $item.ledgerString("accountId"),
                choices: store.data["accounts"].array.filter { !$0["archived"].bool }.map(\.ledgerOption), empty: "Any")
            LedgerField("Account group", $item.ledgerString("groupId"))
            Picker("Type", selection: $item.ledgerString("type")) {
                Text("Any").tag("")
                Text("Expense").tag("expense")
                Text("Income").tag("income")
            }
            Picker("Source", selection: $item.ledgerString("source")) {
                Text("Any").tag("")
                Text("Manual").tag("manual")
                Text("CSV").tag("csv")
                Text("SimpleFIN").tag("simplefin")
                Text("Lunch Flow").tag("lunchflow")
            }
            LedgerField("Day of month", $day, hint: "1–31", keyboard: .numberPad)
            LedgerField("Minimum", $minimum, hint: unit, keyboard: .decimalPad)
            LedgerField("Maximum", $maximum, hint: unit, keyboard: .decimalPad)
        }
    }
    private var effects: some View {
        Section("Apply changes") {
            LedgerChooser(
                title: "Category", selection: $item.ledgerString("categoryId"),
                choices: Ledger.categories(store.data["categories"].array, date: store.today), empty: "Unchanged")
            LedgerField("Set payee", $item.ledgerString("setPayee"))
            LedgerField("Add tags", $tags, hint: "Separate with commas")
            TextField("Set note", text: $item.ledgerString("setNote"), axis: .vertical)
            Picker(
                "Budget",
                selection: Binding(
                    get: { item["exclude"].isNull ? "" : item["exclude"].bool ? "exclude" : "include" },
                    set: {
                        if $0.isEmpty { item.remove("exclude") } else { item["exclude"] = .bool($0 == "exclude") }
                    })
            ) {
                Text("Unchanged").tag("")
                Text("Include").tag("include")
                Text("Exclude").tag("exclude")
            }
        }
    }
    private func save() async throws {
        var value = item
        value["match"] = .string(item["match"].string)
        value["categoryId"] = .string(item["categoryId"].string)
        value["tags"] = .array(Ledger.splitTags(tags).map(JSON.string))
        value.remove("day")
        if !day.isEmpty {
            guard let number = Int(day), (1...31).contains(number) else {
                throw BudgetFailure("Choose a day from 1 to 31.")
            }
            value["day"] = .int(number)
        }
        for (key, text) in [("minAmount", minimum), ("maxAmount", maximum)] {
            value.remove(key)
            if !text.isEmpty { value[key] = .int(try Ledger.amount(text, currency: unit, signed: true)) }
        }
        try await store.save(["kind": "rule", "value": value])
    }
}

private struct RulePreview: View {
    @Environment(BudgetStore.self) private var store
    let rule: JSON
    @State private var changes = [JSON]()
    @State private var checked = Set<String>()
    @State private var error: String?
    var body: some View {
        LedgerForm(
            title: "Preview Matches", label: "Apply", disabled: checked.isEmpty || checked.count > 5000,
            action: {
                try await store.save([
                    "kind": "applyRule", "ruleId": rule["id"], "ids": .array(checked.map(JSON.string)),
                ])
            }
        ) {
            if let error { Text(error) }
            if changes.isEmpty {
                ContentUnavailableView(
                    "No Changes", systemImage: "checkmark.circle",
                    description: Text("This rule would leave your transactions unchanged."))
            } else {
                if store.canEdit {
                    Button(checked.isEmpty ? "Select All" : "Deselect All") {
                        checked = checked.isEmpty ? Set(changes.map { $0["before"].id }) : []
                    }.disabled(checked.isEmpty && changes.count > 5000)
                }
                ForEach(Array(changes.enumerated()), id: \.offset) { _, change in
                    Section {
                        let id = change["before"].id
                        Toggle(
                            "Apply change",
                            isOn: Binding(
                                get: { checked.contains(id) },
                                set: {
                                    if $0 { checked.insert(id) } else { checked.remove(id) }
                                })
                        ).disabled(!store.canEdit)
                        ForEach(["before", "after"], id: \.self) { field in
                            VStack(alignment: .leading) {
                                Text(field.capitalized).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                                TransactionRow(entry: change[field])
                                let extras = [
                                    change[field]["tags"].ledgerText, change[field]["note"].string,
                                    change[field]["location"].string,
                                ]
                                .filter { !$0.isEmpty }.joined(separator: " · ")
                                if !extras.isEmpty { Text(extras).font(.caption) }
                            }
                        }
                    }
                }
            }
        }
        .task(id: store.data["revision"]) {
            do {
                changes = try store.evaluate("previewRun", [store.data, rule]).array
                checked = []
            } catch { self.error = error.localizedDescription }
        }
    }
}
