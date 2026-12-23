import CryptoKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

private struct StatementDocument: FileDocument {
    static let workbook =
        UTType(filenameExtension: "xlsx")
        ?? UTType(importedAs: "org.openxmlformats.spreadsheetml.sheet", conformingTo: .data)
    static let readableContentTypes: [UTType] = [.commaSeparatedText, workbook]
    let data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

struct FileCenter: View {
    @Environment(BudgetStore.self) private var store
    let rows: [JSON]?
    init(rows: [JSON]? = nil) { self.rows = rows }
    @State private var importing = false
    @State private var jobs: [JSON] = []
    @State private var history: [JSON] = []
    @State private var undo: JSON?
    @State private var watch = 0
    @State private var historyIssue: String?
    @State private var previousSample: JSON?
    @State private var notice = ""
    @State private var loading = false
    @State private var issue: String?
    @State private var document: StatementDocument?
    @State private var filename = ""
    @State private var exporting = false
    private var all: [JSON] { store.data["transactions"].array }
    private var hasAccount: Bool { store.data["accounts"].array.contains { !$0["archived"].bool } }

    var body: some View {
        List {
            if !notice.isEmpty {
                Section { Label(notice, systemImage: "checkmark.circle.fill").foregroundStyle(.secondary) }
            }
            if store.canEdit {
                Section {
                    Button {
                        importing = true
                    } label: {
                        Label("Import Statement", systemImage: "square.and.arrow.down")
                    }.disabled(!store.online || !hasAccount)
                    exportMenu("Download Template", symbol: "doc.badge.plus", entries: nil)
                } footer: {
                    if !hasAccount {
                        Text("Add an account before importing a statement.")
                    } else if !store.online {
                        Text("Reconnect to import statements or check an import.")
                    } else {
                        Text(
                            "Choose a CSV, TSV, Excel workbook, OFX, QFX or QIF file. You can review every row before importing."
                        )
                    }
                }
            }
            Section {
                if let rows {
                    exportMenu(
                        "Matching Transactions (\(rows.count))", symbol: "line.3.horizontal.decrease.circle",
                        entries: rows)
                }
                exportMenu("All Transactions (\(all.count))", symbol: "square.and.arrow.up", entries: all)
            } header: {
                Text("Export")
            } footer: {
                Text("Exports include transaction details, notes and account names. Save them somewhere private.")
            }
            if let previousSample, store.isDemo, previousSample["revision"].int + 1 == store.data["revision"].int {
                Section {
                    Button("Undo Sample Import") {
                        do {
                            try store.replaceDemo(previousSample)
                            self.previousSample = nil
                            notice = "Sample import undone."
                        } catch { issue = error.localizedDescription }
                    }
                }
            }
            if store.canEdit && !store.isDemo && store.online { historySections }
        }
        .disabled(loading)
        .overlay {
            if loading { ProgressView().controlSize(.large).padding().background(.regularMaterial, in: .circle) }
        }
        .navigationTitle("Import & Export")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $importing) {
            StatementImport { count, previous in
                previousSample = previous
                notice =
                    previous == nil
                    ? "Import submitted. Check progress below." : "Imported \(count) sample transactions."
                watch += 1
            }
        }
        .sheet(item: $undo) { item in
            UndoImport(preview: item) {
                notice = "Import undone. Later edits were kept."
                watch += 1
            }
        }
        .fileExporter(
            isPresented: $exporting, document: document,
            contentType: filename.hasSuffix(".xlsx") ? StatementDocument.workbook : .commaSeparatedText,
            defaultFilename: filename
        ) { result in
            if case .failure(let error) = result { issue = error.localizedDescription }
            document = nil
        }.onChange(of: exporting) { if !exporting { document = nil } }
        .alert("Couldn’t Finish", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(issue ?? "")
        }
        .refreshable { watch += 1 }
        .task(id: "\(store.scope)-\(store.online)-\(store.canEdit)-\(watch)") { await monitor() }
    }

    private func exportMenu(_ title: String, symbol: String, entries: [JSON]?) -> some View {
        Menu {
            Button("CSV") { export(entries, format: "csv") }
            Button("Excel Workbook") { export(entries, format: "xlsx") }
        } label: {
            Label(title, systemImage: symbol)
        }
        .disabled(entries?.isEmpty == true)
    }

    private func export(_ entries: [JSON]?, format: String) {
        guard !loading else { return }
        loading = true
        let identity = store.scope
        // The shared exporter only looks up account currencies and category paths.
        // Avoid encoding every transaction twice, especially for filtered exports.
        let ledger: JSON = ["accounts": store.data["accounts"], "categories": store.data["categories"]]
        Task {
            defer { loading = false }
            do {
                let bytes = try await Task.detached(priority: .userInitiated) {
                    let engine = LedgerEngine()
                    let value: JSON
                    if let entries {
                        value = try engine.call("exportRows", [ledger, .array(entries), .string(format)])
                    } else {
                        value = try engine.call("template", [.string(format)])
                    }
                    if format == "csv" { return Data(value.string.utf8) }
                    return Data(value.string.utf16.map { UInt8(truncatingIfNeeded: $0) })
                }.value
                guard store.scope == identity else { return }
                guard !bytes.isEmpty else { throw BudgetFailure("Couldn’t create this file.") }
                filename = (entries == nil ? "phooey-budget-template" : "phooey-budget-\(store.today)") + "." + format
                document = StatementDocument(bytes)
                exporting = true
            } catch { issue = error.localizedDescription }
        }
    }

    @ViewBuilder private var historySections: some View {
        if let historyIssue {
            Section {
                Text(historyIssue).foregroundStyle(.secondary)
                Button("Check Again") { watch += 1 }
            }
        }
        if !jobs.isEmpty {
            Section("Recent Imports") {
                ForEach(jobs) { job in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(job["status"].string.capitalized).font(.headline)
                        Text(settingsDate(job["updated"])).font(.subheadline).foregroundStyle(.secondary)
                        let total = job["total"].int
                        if total > 0 {
                            if ["queued", "running"].contains(job["status"].string) {
                                ProgressView(value: Double(job["processed"].int), total: Double(total))
                            }
                            Text("\(job["processed"].int) of \(total) rows").font(.subheadline).monospacedDigit()
                        }
                        if !job["error"].string.isEmpty { Text(job["error"].string).font(.subheadline) }
                        if store.isOwner && ["paused", "failed"].contains(job["status"].string) {
                            Button("Resume Import") { jobAction(job.id, resume: true) }
                        }
                    }.padding(.vertical, 4)
                }
            }
        }
        if !history.isEmpty {
            Section {
                ForEach(history) { item in
                    Button {
                        jobAction(item.id, resume: false)
                    } label: {
                        LabeledContent {
                            Image(systemName: "arrow.uturn.backward.circle").foregroundStyle(.tint)
                        } label: {
                            Text(settingsDate(item["updated"]))
                            Text("\(item["count"].int) records")
                        }
                    }.accessibilityHint("Review undo")
                }
            } header: {
                Text("Undo an Import")
            } footer: {
                Text("Choose a batch to review which changes can be undone. Later edits are kept.")
            }
        }
    }

    private func jobAction(_ id: String, resume: Bool) {
        loading = true
        Task {
            defer { loading = false }
            do {
                if resume {
                    _ = try await store.request("/jobs/\(id)/resume", method: "POST", body: [:])
                    watch += 1
                } else {
                    var review = try await store.request("/imports/undo", method: "POST", body: ["job": .string(id)])
                    review["id"] = .string(id)
                    undo = review
                }
            } catch { issue = error.localizedDescription }
        }
    }

    private func monitor() async {
        guard store.online, store.canEdit, !store.isDemo else { return }
        historyIssue = nil
        do {
            repeat {
                let next = try await store.request("/jobs?kind=import")["jobs"].array
                try Task.checkCancellation()
                let running = next.contains { ["queued", "running"].contains($0["status"].string) }
                let changed = next != jobs
                jobs = next
                if changed { await store.refresh() }
                try Task.checkCancellation()
                if !running || changed { history = try await store.request("/imports/history").array }
                if !running { break }
                try await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { historyIssue = error.localizedDescription } }
    }
}

private struct UndoImport: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let preview: JSON
    var completed: () -> Void
    @State private var working = false
    @State private var issue: String?
    @State private var confirm = false

    var body: some View {
        NavigationStack {
            List {
                Section("Changes") {
                    LabeledContent("Remove", value: preview["removed"].int.formatted())
                    LabeledContent("Restore", value: preview["restored"].int.formatted())
                    LabeledContent("Keep Later Edits", value: preview["edited"].array.count.formatted())
                }
                if !preview["edited"].array.isEmpty {
                    Section("Keep") {
                        ForEach(preview["edited"].array.indices, id: \.self) { index in
                            Text(preview["edited"][index].string)
                        }
                    }
                }
                Section {
                    Button("Undo Import", role: .destructive) { confirm = true }
                        .disabled(
                            preview["removed"].int + preview["restored"].int == 0 || !store.online || !store.canEdit)
                    if let issue { Text(issue).foregroundStyle(.secondary) }
                }
            }
            .navigationTitle("Review Undo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .disabled(working)
            .interactiveDismissDisabled(working)
            .confirmationDialog("Undo this import?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Undo Import", role: .destructive) {
                    working = true
                    Task {
                        defer { working = false }
                        do {
                            _ = try await store.request(
                                "/imports/undo", method: "POST",
                                body: ["job": .string(preview.id), "revision": preview["revision"]])
                            await store.refresh()
                            completed()
                            dismiss()
                        } catch { issue = error.localizedDescription }
                    }
                }
            }
        }
    }
}

// Resolve a security-scoped URL while the picker grant is active. No statement
// or workbook contents are written to preferences, caches or temporary files.
private struct StatementSource: Sendable {
    var names: [String]
    var contents: [String]
    var shared: [String] = []
    var epoch1904 = false
    var spreadsheet = false

    static func open(_ url: URL) throws -> Self {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let ext = url.pathExtension.lowercased()
        guard ["csv", "tsv", "qif", "ofx", "qfx", "xlsx"].contains(ext) else {
            throw BudgetFailure("Choose a CSV, TSV, QIF, OFX, QFX or XLSX file.")
        }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: 5_000_001) ?? Data()
        guard data.count <= 5_000_000 else { throw BudgetFailure("Choose a statement up to 5 MB.") }
        if ext != "xlsx" {
            guard let text = String(data: data, encoding: .utf8) else {
                throw BudgetFailure("Save the statement as UTF-8 and try again.")
            }
            return Self(names: [url.lastPathComponent], contents: [text])
        }
        let binary = String(decoding: data.map { UInt16($0) }, as: UTF16.self)
        let files = try LedgerEngine().call("unpack", [.string(binary)])
        let book = try SpreadsheetXML.read(files["xl/workbook.xml"].string, as: .workbook)
        let links = try SpreadsheetXML.read(files["xl/_rels/workbook.xml.rels"].string, as: .relationships)
        var options = Self(names: [], contents: [], epoch1904: book.epoch1904, spreadsheet: true)
        if case .string(let xml) = files["xl/sharedStrings.xml"] {
            options.shared = try SpreadsheetXML.read(xml, as: .strings).strings
        }
        for (name, id) in book.sheets {
            guard let target = links.relationships[id] else { continue }
            let path = target.hasPrefix("/xl/") ? String(target.dropFirst()) : "xl/" + target
            guard case .string(let xml) = files[path] else { continue }
            options.names.append(name)
            options.contents.append(xml)
        }
        guard !options.names.isEmpty else { throw BudgetFailure("Choose a workbook with at least one worksheet.") }
        return options
    }

    func parse(index: Int) throws -> JSON {
        guard contents.indices.contains(index) else { throw BudgetFailure("Choose a worksheet.") }
        let engine = LedgerEngine()
        let text: JSON
        if spreadsheet {
            let parsed = try SpreadsheetXML.read(contents[index], as: .worksheet, shared: shared, epoch1904: epoch1904)
            text = try engine.call("normalizeStatement", [.array(parsed.matrix)])
        } else {
            text = try engine.call("statementText", [.string(contents[index])])
        }
        guard text.string.utf16.count <= 1_500_000 else {
            throw BudgetFailure("Use at most 1.5 MB of transaction data per import.")
        }
        let parsed = try engine.call("readCSV", [text])
        guard parsed["headers"].array.count >= 3 else {
            throw BudgetFailure("Include separate columns for the date, payee and amount.")
        }
        return parsed
    }
}

// The web workbook reader uses DOMParser. On iOS only the selected sheet is
// parsed with Foundation. Never resolve external references or evaluate cells.
private final class SpreadsheetXML: NSObject, XMLParserDelegate {
    enum Part { case workbook, relationships, strings, worksheet }
    private var part: Part = .workbook
    private(set) var epoch1904 = false
    private(set) var sheets: [(String, String)] = []
    private(set) var relationships: [String: String] = [:]
    private(set) var strings: [String] = []
    private(set) var matrix: [JSON] = []
    private var row: [JSON] = []
    private var column = 0
    private var type = ""
    private var capture = false
    private var value = ""
    private var length = 0
    private var issue: String?
    private lazy var iso: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func read(_ xml: String, as part: Part, shared: [String] = [], epoch1904: Bool = false) throws
        -> SpreadsheetXML
    {
        guard !xml.isEmpty, xml.range(of: "<!DOCTYPE", options: .caseInsensitive) == nil,
            xml.range(of: "<!ENTITY", options: .caseInsensitive) == nil
        else {
            throw BudgetFailure("Unsupported or missing workbook data.")
        }
        let delegate = SpreadsheetXML()
        delegate.part = part
        delegate.strings = shared
        delegate.epoch1904 = epoch1904
        let parser = XMLParser(data: Data(xml.utf8))
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        parser.delegate = delegate
        guard parser.parse(), delegate.issue == nil else {
            throw BudgetFailure(delegate.issue ?? "Invalid spreadsheet XML.")
        }
        return delegate
    }

    private func reject(_ parser: XMLParser, _ reason: String) {
        issue = reason
        parser.abortParsing()
    }

    func parser(
        _ parser: XMLParser, didStartElement element: String, namespaceURI: String?,
        qualifiedName: String?, attributes a: [String: String] = [:]
    ) {
        let name = element.split(separator: ":").last
        switch part {
        case .workbook:
            if name == "workbookPr" { epoch1904 = ["true", "1"].contains(a["date1904"] ?? "") }
            if name == "sheet", let id = a["r:id"] {
                guard sheets.count < 500 else { return reject(parser, "Use a smaller workbook.") }
                sheets.append((a["name"] ?? "Sheet \(sheets.count + 1)", id))
            }
        case .relationships:
            if name == "Relationship", let id = a["Id"], let path = a["Target"] {
                if a["TargetMode"] == "External" { return reject(parser, "Remove external links before importing.") }
                relationships[id] = path
            }
        case .strings:
            if name == "si" {
                capture = true
                value = ""
            }
        case .worksheet:
            if name == "f" {
                return reject(parser, "This worksheet contains formulas. Paste the values into a new worksheet first.")
            }
            if name == "row" { row = [] }
            if name == "c" {
                type = a["t"] ?? ""
                value = ""
                column = 0
                for letter in (a["r"] ?? "").utf8.prefix(while: { (65...90).contains($0) }) {
                    column = column * 26 + Int(letter) - 64
                    if column > 101 { return reject(parser, "Use a worksheet with at most 101 columns.") }
                }
                column = column == 0 ? row.count : column - 1
                if column > 100 { return reject(parser, "Use a worksheet with at most 101 columns.") }
            }
            if name == "v" || name == "is" { capture = true }
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        if capture { value += string }
    }

    func parser(_ parser: XMLParser, didEndElement element: String, namespaceURI: String?, qualifiedName: String?) {
        let name = element.split(separator: ":").last
        if part == .strings && name == "si" {
            strings.append(value)
            capture = false
        }
        guard part == .worksheet else { return }
        if name == "v" || name == "is" { capture = false }
        if name == "c" {
            if type == "s" {
                guard let index = Int(value), strings.indices.contains(index) else {
                    return reject(parser, "The worksheet has an invalid text reference.")
                }
                value = strings[index]
            }
            // Count referenced strings each time. A tiny sharedStrings.xml can
            // expand to many megabytes when the same cell is repeated.
            length += value.utf16.count + 3
            guard length <= 1_500_000 else {
                return reject(parser, "Use at most 1.5 MB of transaction data per import.")
            }
            if let header = matrix.first?[column].string.lowercased(),
                ["date", "posted", "posting date", "transaction date"].contains(header),
                value.range(of: #"^\d{4,6}(\.\d+)?$"#, options: .regularExpression) != nil, let day = Double(value)
            {
                value = iso.string(
                    from: Date(timeIntervalSince1970: (floor(day) - (epoch1904 ? 24107 : 25569)) * 86400))
            }
            while row.count <= column { row.append("") }
            row[column] = .string(value)
        }
        if name == "row", row.contains(where: { !$0.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
            guard matrix.count < 5001 else { return reject(parser, "Use up to 5,000 transactions per worksheet.") }
            matrix.append(.array(row))
        }
    }
}

private struct StatementImport: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    var completed: (Int, JSON?) -> Void
    @State private var account = ""
    @State private var picking = false
    @State private var source: StatementSource?
    @State private var sheet = 0
    @State private var file = ""
    @State private var headers: [String] = []
    @State private var mapping: JSON = [:]
    @State private var profile = ""
    @State private var remember = false
    @State private var preview: ImportSelection?
    @State private var work = ""
    @State private var issue: String?
    @State private var confirm = false
    private var accounts: [JSON] { store.data["accounts"].array.filter { !$0["archived"].bool } }

    var body: some View {
        NavigationStack {
            List {
                if let preview {
                    ImportReview(selection: Binding(get: { self.preview ?? preview }, set: { self.preview = $0 }))
                } else {
                    configure
                }
            }
            .navigationTitle(preview == nil ? "Import Statement" : "Review Import")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if preview == nil { Button("Cancel") { dismiss() } } else { Button("Columns") { preview = nil } }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if let preview {
                        Button("Import") { confirm = true }
                            .disabled(preview.count == 0 || !store.online || !store.canEdit)
                    } else {
                        Button("Preview") { check() }.disabled(
                            headers.isEmpty || account.isEmpty || !store.online || !store.canEdit)
                    }
                }
            }
            .disabled(!work.isEmpty)
            .interactiveDismissDisabled(!work.isEmpty)
            .overlay {
                if !work.isEmpty {
                    ProgressView(work).padding().background(.regularMaterial, in: .rect(cornerRadius: 20))
                }
            }
            .alert("Check the Statement", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } }))
            {
                Button("OK", role: .cancel) {}
            } message: {
                Text(issue ?? "")
            }
            .confirmationDialog(
                "Import \(preview?.count ?? 0) transactions?", isPresented: $confirm, titleVisibility: .visible
            ) {
                Button("Import") { submit() }
            } message: {
                let replacements = preview?.decisions.values.filter { $0 == "replace" }.count ?? 0
                if replacements > 0 {
                    Text("This replaces \(replacements) existing transactions with the imported details.")
                } else {
                    Text("Only the selected rows will be imported.")
                }
            }
            .fileImporter(isPresented: $picking, allowedContentTypes: [.data]) { result in
                switch result {
                case .success(let url): open(url)
                case .failure(let error): issue = error.localizedDescription
                }
            }
            .onAppear { if account.isEmpty { account = accounts.first?.id ?? "" } }
        }
    }

    @ViewBuilder private var configure: some View {
        Section {
            Picker("Default Account", selection: $account) {
                ForEach(accounts) { item in Text("\(item["name"].string) · \(item["currency"].string)").tag(item.id) }
            }
            Button {
                picking = true
            } label: {
                Label(file.isEmpty ? "Choose Statement" : file, systemImage: "doc.badge.plus")
            }
            if let source, source.names.count > 1 {
                Picker("Worksheet", selection: $sheet) {
                    ForEach(source.names.indices, id: \.self) { index in Text(source.names[index]).tag(index) }
                }.onChange(of: sheet) { load(source, index: sheet) }
            }
        } footer: {
            if headers.isEmpty {
                Text(
                    "Choose up to 5,000 rows or 1.5 MB of data. Use a single header row and values without formulas. YNAB Register and Wallet CSV exports are supported."
                )
            } else if !store.isDemo {
                Text(
                    "Preview sends this worksheet to your hosted household to find matches. Only a confirmed import changes transactions."
                )
            }
        }
        if !headers.isEmpty {
            Section("Required Columns") {
                ForEach(["date", "payee", "amount"], id: \.self) { field in column(field, required: true) }
                Picker(
                    "Date Format",
                    selection: Binding(
                        get: { mapping["dateFormat"].string }, set: { mapping["dateFormat"] = .string($0) })
                ) {
                    Text("YYYY-MM-DD").tag("iso")
                    Text("MM/DD/YYYY").tag("mdy")
                    Text("DD/MM/YYYY").tag("dmy")
                }
                Toggle(
                    "Reverse Amount Signs",
                    isOn: Binding(get: { mapping["invert"].bool }, set: { mapping["invert"] = .bool($0) }))
            }
            Section {
                ForEach(
                    ["category", "type", "account", "currency", "tags", "notes", "reference", "pending"], id: \.self
                ) { field in
                    column(field, required: false)
                }
            } header: {
                Text("Other Columns")
            } footer: {
                Text(
                    "If expenses are positive, reverse the signs. An account column overrides the default account on rows where it has a value."
                )
            }
            if !store.isDemo {
                Section {
                    Toggle("Remember Columns", isOn: $remember)
                } footer: {
                    Text("Only the column positions and formatting choices are saved on this device.")
                }
            }
        }
    }

    private func column(_ field: String, required: Bool) -> some View {
        Picker(
            field.capitalized,
            selection: Binding(
                get: { mapping[field].isNull ? -1 : mapping[field].int },
                set: { mapping[field] = $0 == -1 ? .null : .int($0) })
        ) {
            if !required { Text(field == "category" ? "Use Rules" : "Ignore").tag(-1) }
            ForEach(headers.indices, id: \.self) { index in
                Text("\(index + 1) · \(headers[index].isEmpty ? "Unnamed" : String(headers[index].prefix(100)))").tag(
                    index)
            }
        }
    }

    private func open(_ url: URL) {
        file = url.lastPathComponent
        source = nil
        headers = []
        work = "Reading statement"
        Task {
            do {
                let opened = try await Task.detached(priority: .userInitiated) { try StatementSource.open(url) }.value
                sheet = 0
                source = opened
                load(opened, index: 0)
            } catch {
                work = ""
                issue = error.localizedDescription
            }
        }
    }

    @State private var statement = ""
    private func load(_ source: StatementSource, index: Int) {
        work = "Checking columns"
        headers = []
        Task {
            defer { work = "" }
            do {
                let parsed = try await Task.detached(priority: .userInitiated) { try source.parse(index: index) }.value
                statement = parsed["text"].string
                headers = parsed["headers"].array.map(\.string)
                mapping = parsed["mapping"]
                let digest = SHA256.hash(data: try parsed["headers"].encoded())
                profile = preferenceKey(store, "columns." + Data(digest).base64EncodedString())
                remember = false
                if !store.isDemo, let saved = UserDefaults.standard.data(forKey: profile),
                    let previous = try? JSONDecoder().decode(JSON.self, from: saved)
                {
                    mapping = previous
                    remember = true
                }
            } catch { issue = error.localizedDescription }
        }
    }

    private var input: JSON { ["text": .string(statement), "accountId": .string(account), "mapping": mapping] }

    private func check() {
        guard work.isEmpty else { return }
        work = "Checking rows"
        Task {
            defer { work = "" }
            do {
                let data = store.data
                let payload = input
                let result: JSON
                if store.isDemo {
                    result = try await Task.detached(priority: .userInitiated) {
                        try LedgerEngine().call("previewCSV", [data, payload])
                    }.value
                } else {
                    result = try await store.request("/imports/preview", method: "POST", body: payload)
                    if remember {
                        UserDefaults.standard.set(try mapping.encoded(), forKey: profile)
                    } else {
                        UserDefaults.standard.removeObject(forKey: profile)
                    }
                }
                guard !result["rows"].array.isEmpty, !result["revision"].isNull else {
                    throw BudgetFailure("The file has no transactions to review.")
                }
                preview = ImportSelection(result)
            } catch { issue = error.localizedDescription }
        }
    }

    private func submit() {
        guard let preview, preview.count > 0, work.isEmpty else { return }
        work = "Importing"
        Task {
            defer { work = "" }
            do {
                if store.isDemo {
                    let previous = store.data
                    let next = try await Task.detached(priority: .userInitiated) { try preview.sample(previous) }.value
                    guard store.data["revision"] == preview.revision else {
                        throw BudgetFailure("Review this statement again. The sample has changed.")
                    }
                    try store.replaceDemo(next)
                    completed(preview.count, previous)
                } else {
                    var body = input
                    body["revision"] = preview.revision
                    body["skipRows"] = .array(preview.skipped.sorted().map(JSON.int))
                    body["decisions"] = .object(preview.decisions.mapValues(JSON.string))
                    _ = try await store.request("/imports", method: "POST", body: body)
                    completed(preview.count, nil)
                }
                dismiss()
            } catch { issue = error.localizedDescription }
        }
    }
}

private struct ImportSelection: Sendable {
    let revision: JSON
    let rows: [JSON]
    let issues: [JSON]
    let invalid: Int
    var skipped = Set<Int>()
    var decisions: [String: String] = [:]
    var count: Int { rows.count - skipped.count }

    init(_ preview: JSON) {
        revision = preview["revision"]
        rows = preview["rows"].array
        issues = rows.filter { $0["duplicate"].bool || !$0["error"].isNull }
        invalid = issues.filter { !$0["error"].isNull }.count
        selectNew()
    }
    mutating func selectNew(duplicates: Bool = false) {
        skipped = Set(
            issues.compactMap { !duplicates || $0["exact"].bool || !$0["error"].isNull ? $0["row"].int : nil })
        decisions = [:]
    }
    mutating func resolve(_ id: Int, value: String) {
        if value == "skip" { skipped.insert(id) } else { skipped.remove(id) }
        decisions[String(id)] = ["replace", "merge"].contains(value) ? value : nil
    }
    func choice(_ id: Int) -> String { skipped.contains(id) ? "skip" : decisions[String(id)] ?? "both" }
    var totals: [String: Int] {
        var sums = [String: Int]()
        for row in rows {
            let value = choice(row["row"].int)
            if value == "skip" || value == "merge" { continue }
            sums[row["accountId"].string, default: 0] +=
                row["amount"].int - (value == "replace" ? row["match"]["amount"].int : 0)
        }
        return sums
    }

    // The sample has no job queue. Use the same validated entries and linked-row
    // checks as the server, then replace the ephemeral sample in one operation.
    func sample(_ data: JSON) throws -> JSON {
        var ids = Set<String>()
        var staged = [JSON]()
        for row in rows {
            let decision = choice(row["row"].int)
            if decision == "skip" { continue }
            let match = row["match"]
            var entry = row["entry"]
            if decision == "merge" {
                var merged = match
                if match["categoryId"].isNull && match["splits"].array.isEmpty && !entry["categoryId"].isNull {
                    merged["categoryId"] = entry["categoryId"]
                }
                for key in ["note", "reference"] where match[key].isNull && !entry[key].isNull {
                    merged[key] = entry[key]
                }
                var tags = match["tags"].array
                for tag in entry["tags"].array where !tags.contains(tag) { tags.append(tag) }
                merged["tags"] = .array(tags)
                merged["edited"] = true
                entry = merged
            }
            if decision == "both" {
                if entry.id.isEmpty || match.id == entry.id { entry["id"] = .string(newID()) }
                if row["duplicate"].bool { entry["review"] = true }
            } else {
                entry["replace"] = true
                entry["id"] = .string(match.id)
            }
            guard ids.insert(entry.id).inserted else {
                throw BudgetFailure("Several selected rows share a transaction ID. Choose only one.")
            }
            entry["currency"] = row["currency"]
            staged.append(entry)
        }
        return try LedgerEngine().call("demoImport", [data, .array(staged), .string(newID())])
    }
}

private struct ImportReview: View {
    @Environment(BudgetStore.self) private var store
    @Binding var selection: ImportSelection
    @State private var issuesOnly = false
    @State private var page = 0
    private let pageSize = 40

    var body: some View {
        let totals = selection.totals
        let rows = issuesOnly ? selection.issues : selection.rows
        let first = min(page * pageSize, rows.count)
        let end = min(first + pageSize, rows.count)
        Section {
            LabeledContent("Selected", value: "\(selection.count) of \(selection.rows.count)").font(.headline)
            if !selection.issues.isEmpty {
                Text("\(selection.issues.count - selection.invalid) possible duplicates · \(selection.invalid) invalid")
                    .foregroundStyle(.secondary)
                Toggle("Only Show Issues", isOn: $issuesOnly).onChange(of: issuesOnly) { page = 0 }
            }
            Menu {
                Button("Select New Rows") { selection.selectNew() }
                if !selection.issues.isEmpty {
                    Button("Keep Both Where Possible") { selection.selectNew(duplicates: true) }
                    if selection.issues.contains(where: { $0["canReplace"].bool && !$0["exact"].bool }) {
                        Button("Merge All Eligible") { resolveAll("merge") }
                        Button("Use Imported Where Eligible") { resolveAll("replace") }
                    }
                }
                Button("Clear Selection") {
                    selection.skipped = Set(selection.rows.map { $0["row"].int })
                    selection.decisions = [:]
                }
            } label: {
                Label("Select Rows", systemImage: "checklist")
            }
        } footer: {
            if !selection.issues.isEmpty {
                Text(
                    "Invalid rows and exact matches are skipped. Merge keeps the recorded amount and fills in missing notes, categories, references and tags."
                )
            }
        }
        if !totals.isEmpty {
            Section("Balance Changes") {
                ForEach(totals.keys.sorted(), id: \.self) { id in
                    let account = store.account(id)
                    LabeledContent(
                        account["name"].string, value: store.money(totals[id] ?? 0, account["currency"].string)
                    )
                    .monospacedDigit()
                }
            }
        }
        Section("Rows \(first + 1)–\(end) of \(rows.count)") {
            ForEach(rows[first..<end], id: \.statementRowNumber) { row in
                StatementRow(
                    row: row,
                    choice: Binding(
                        get: { selection.choice(row["row"].int) },
                        set: { selection.resolve(row["row"].int, value: $0) }))
            }
        }
        if rows.count > pageSize {
            Section {
                HStack {
                    Button("Previous") { page -= 1 }.disabled(page == 0)
                    Spacer()
                    Button("Next") { page += 1 }.disabled(end == rows.count)
                }.buttonStyle(.borderless)
            }
        }
    }

    private func resolveAll(_ action: String) {
        var copy = selection
        for row in copy.issues where row["canReplace"].bool && !row["exact"].bool && row["error"].isNull {
            copy.resolve(row["row"].int, value: action)
        }
        selection = copy
    }
}

extension JSON {
    fileprivate var statementRowNumber: Int { self["row"].int }
}

private struct StatementRow: View {
    @Environment(BudgetStore.self) private var store
    let row: JSON
    @Binding var choice: String

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text("Row \(row["row"].int)").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                Spacer()
                if !row["error"].isNull {
                    Text("Skipped").font(.caption.weight(.semibold)).foregroundStyle(.orange)
                } else if row["duplicate"].bool {
                    Text(row["reason"].string).font(.caption.weight(.medium)).foregroundStyle(.secondary)
                }
            }
            if !row["error"].isNull {
                if !row["payee"].string.isEmpty { Text(row["payee"].string) }
                Text(row["error"].string).foregroundStyle(.secondary).font(.subheadline)
            } else if row["duplicate"].bool {
                detail(row["entry"])
                if !row["exact"].bool {
                    if !row["match"].isNull {
                        DisclosureGroup("Existing Transaction") { detail(row["match"]) }.font(.subheadline)
                    }
                    Picker("Use", selection: $choice) {
                        Text(row["match"].isNull ? "Skip" : "Keep Existing").tag("skip")
                        if row["canReplace"].bool {
                            Text("Merge").tag("merge")
                            Text("Use Imported").tag("replace")
                        }
                        Text("Keep Both").tag("both")
                    }
                }
            } else {
                Toggle(isOn: Binding(get: { choice != "skip" }, set: { choice = $0 ? "both" : "skip" })) {
                    detail(row["entry"])
                }
            }
        }.padding(.vertical, 4)
    }

    private func detail(_ item: JSON) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(item["payee"].string).font(.headline)
            Text(store.money(item["amount"].int, row["currency"].string)).monospacedDigit()
            Text("\(dayLabel(item["date"].string)) · \(store.account(item["accountId"].string)["name"].string)")
            if !item["categoryId"].isNull { Text(store.category(item["categoryId"].string)["name"].string) }
            if !item["note"].string.isEmpty { Text(item["note"].string) }
            if !item["tags"].array.isEmpty { Text(item["tags"].array.map(\.string).joined(separator: ", ")) }
        }.font(.subheadline)
    }
}
