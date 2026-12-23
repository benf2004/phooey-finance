import SwiftUI

struct SpendingPivot: View {
    @Environment(BudgetStore.self) var store
    let result: JSON
    @Binding var filters: JSON
    @State private var dimension = "category"
    @State private var column = "month"
    @State private var heat = true
    @State private var table: JSON = .null
    @State private var saving = false
    @State private var name = ""
    @State private var export: ExportedReport?
    @State private var exporting = false
    @State private var removing: JSON?
    private let fields = ["category", "payee", "account", "month", "type"]
    private var code: String { result["currency"].string }
    private var keys: [String] { table["columns"].array.map(\.string) }
    private var names: [String] { table["cells"].object.keys.sorted() }
    private var maxAmount: Double {
        table["cells"].object.values.flatMap { $0.object.values }.map { abs($0["amount"].double) }.max() ?? 0
    }
    private func total(_ name: String) -> Int { table["cells"][name].object.values.reduce(0) { $0 + $1["amount"].int } }
    var body: some View {
        List {
            Section {
                Picker("Rows", selection: $dimension) { ForEach(fields, id: \.self) { Text($0.capitalized) } }
                Picker("Columns", selection: $column) { ForEach(fields, id: \.self) { Text($0.capitalized) } }
                Toggle("Shade by Amount", isOn: $heat)
            } footer: {
                Text(
                    "\(dayLabel(result["report"]["start"].string)) – \(dayLabel(result["report"]["end"].string)) · \(code)"
                )
            }
            if names.isEmpty {
                ContentUnavailableView(
                    "No Spending", systemImage: "tablecells",
                    description: Text("Change the report filters or choose another period."))
            } else {
                Section {
                    ScrollView(.horizontal) {
                        Grid(alignment: .trailing, horizontalSpacing: 10, verticalSpacing: 6) {
                            GridRow {
                                Text(dimension.capitalized).gridColumnAlignment(.leading)
                                ForEach(keys, id: \.self) { Text($0) }
                                Text("Total")
                            }.font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                            let high = maxAmount
                            ForEach(names, id: \.self) { name in
                                GridRow {
                                    Text(name).frame(maxWidth: 200, alignment: .leading)
                                    ForEach(keys, id: \.self) { key in
                                        value(name, key, high)
                                    }
                                    Text(store.money(total(name), code)).fontWeight(.semibold)
                                }
                            }
                        }.monospacedDigit().font(.subheadline).padding(.vertical, 6)
                    }
                    Button("Export Pivot CSV", systemImage: "square.and.arrow.up") { download() }
                }
            }
            Section("Saved views") {
                ForEach(store.data["views"].array) { item in
                    Button(item["name"].string) {
                        dimension = item["dimension"].string
                        column = item["column"].string
                        heat = item["heatmap"].bool
                        var next: JSON = ["currency": item["currency"]]
                        for key in ["categoryId", "accountId", "start", "end"] {
                            let field = ["start", "end"].contains(key) ? filters[key] : item[key]
                            if !field.isNull { next[key] = field }
                        }
                        filters = next
                    }
                    .swipeActions(allowsFullSwipe: false) {
                        if store.planWritable { Button("Delete", role: .destructive) { removing = item } }
                    }
                }
                if store.canEdit {
                    Button("Save View", systemImage: "plus") { saving = true }.disabled(!store.planWritable)
                }
            }
        }
        .navigationTitle("Spending Pivot")
        .task(
            id: JSON.array([
                store.data["revision"], .string(dimension), .string(column), result["report"]["start"], filters,
            ])
        ) {
            do { table = try store.evaluate("pivot", [store.data, result, .string(dimension), .string(column)]) } catch
            { store.error = error.localizedDescription }
        }
        .alert("Save View", isPresented: $saving) {
            TextField("Name", text: $name)
            Button("Save") { Task { await save() } }.disabled(name.ledgerTrim.isEmpty)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Save this layout and its account, category and currency filters for the household.")
        }
        .confirmationDialog(
            "Delete this saved view?",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing
        ) { item in
            Button("Delete", role: .destructive) {
                Task {
                    do { try await store.save(["kind": "removeValue", "collection": "views", "id": item["id"]]) } catch
                    { store.error = error.localizedDescription }
                }
            }
        }
        .fileExporter(
            isPresented: $exporting, document: export, contentType: .commaSeparatedText,
            defaultFilename: "Spending Pivot"
        ) { status in
            if case .failure(let e) = status { store.error = e.localizedDescription }
        }
    }
    @ViewBuilder private func value(_ name: String, _ key: String, _ high: Double) -> some View {
        let cell = table["cells"][name][key]
        if cell.isNull {
            Text("—").foregroundStyle(.tertiary)
        } else {
            NavigationLink {
                ReportItems(
                    items: result["report"]["transactions"].array.compactMap { row in
                        guard let portion = cell["parts"].object[row.id] else { return nil }
                        var v = row
                        v["amount"] = portion
                        return v
                    }, title: name + " · " + key)
            } label: {
                Text(store.money(cell["amount"].int, code)).padding(.horizontal, 6).frame(minHeight: 44)
                    .background(
                        Color.accentColor.opacity(heat ? 0.17 * abs(cell["amount"].double) / max(1, high) : 0),
                        in: RoundedRectangle(cornerRadius: 8))
            }.buttonStyle(.borderless)
        }
    }
    private func save() async {
        var item: JSON = [
            "id": .string(newID()), "name": .string(name.ledgerTrim), "dimension": .string(dimension),
            "column": .string(column), "currency": .string(code), "heatmap": .bool(heat),
        ]
        for field in ["categoryId", "accountId"] where !filters[field].isNull { item[field] = filters[field] }
        do {
            try await store.save(["kind": "view", "value": item])
            name = ""
        } catch { store.error = error.localizedDescription }
    }
    private func download() {
        let headers = [dimension.capitalized] + keys + ["Total \(code)"]
        var matrix: [JSON] = [.array(headers.map(JSON.string))]
        for key in names {
            var row: [JSON] = [.string(key)]
            for k in keys {
                row.append(
                    .double(NSDecimalNumber(decimal: units(table["cells"][key][k]["amount"].int, code)).doubleValue))
            }
            row.append(.double(NSDecimalNumber(decimal: units(total(key), code)).doubleValue))
            matrix.append(.array(row))
        }
        do {
            export = try ExportedReport(store.evaluate("encodeCSV", [.array(matrix)]).string)
            exporting = true
        } catch { store.error = error.localizedDescription }
    }
}
