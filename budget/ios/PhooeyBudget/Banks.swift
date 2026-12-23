import AuthenticationServices
import SwiftUI

struct BankConnections: View {
    @Environment(BudgetStore.self) private var store
    @State private var revision = 0

    var body: some View {
        List {
            if store.isDemo {
                ContentUnavailableView(
                    "Sample Household", systemImage: "building.columns",
                    description: Text("Sign in to manage real bank connections."))
            } else if !store.online {
                ContentUnavailableView(
                    "You’re Offline", systemImage: "wifi.slash", description: Text("Reconnect to check bank updates."))
            } else {
                ForEach([false, true], id: \.self) { lunchFlow in
                    BankProvider(lunchFlow: lunchFlow, statusVersion: revision)
                }
            }
        }
        .navigationTitle("Bank Connections")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { revision += 1 }
    }
}

private struct ProviderHistory: View {
    @Environment(BudgetStore.self) private var store
    let slot: Int
    let connectionError: String
    let revision: Int
    let updateStatus: () async -> Void
    @State private var jobs: [JSON] = []
    @State private var refresh = 0
    @State private var issue: String?
    @State private var resuming = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let latest = jobs.first { jobRow(latest, latest: true) }
            if jobs.count > 1 {
                DisclosureGroup("Earlier Syncs") {
                    ForEach(jobs.dropFirst()) { job in jobRow(job, latest: false) }
                }
            }
            if let issue {
                Text(issue).foregroundStyle(.secondary)
                Button("Retry History") { refresh += 1 }
            }
        }.task(id: "\(store.scope)-\(slot)-\(revision)-\(refresh)") { await monitor() }
    }

    private func jobRow(_ job: JSON, latest: Bool) -> some View {
        let error = job["error"].string
        let status = job["status"].string
        let label = status == "complete" && !error.isEmpty ? "Partial" : status.capitalized
        return VStack(alignment: .leading, spacing: 6) {
            LabeledContent(latest ? "Latest Sync" : "Sync", value: label)
            Text(settingsDate(job["updated"])).font(.subheadline).foregroundStyle(Color("SupportingText"))
            if job["total"].int > 0 {
                Text("\(job["processed"].int) of \(job["total"].int) records").font(.subheadline).monospacedDigit()
            }
            if !error.isEmpty && (!latest || error != connectionError) { Text(error).font(.subheadline) }
            if store.isOwner && ["paused", "failed"].contains(status) {
                Button("Resume Sync") { Task { await resume(job.id) } }.buttonStyle(.borderless).disabled(resuming)
            }
        }.padding(.vertical, 4)
    }

    private func monitor() async {
        guard !store.isDemo, store.online else { return }
        issue = nil
        do {
            repeat {
                let updated = try await store.request("/jobs?kind=sync&slot=\(slot)")["jobs"].array
                try Task.checkCancellation()
                let changed = jobs != updated
                let running = updated.contains { ["running", "queued"].contains($0["status"].string) }
                jobs = updated
                if changed {
                    if !running { await updateStatus() }
                    await store.refresh()
                }
                if !running { return }
                try await Task.sleep(for: .seconds(3))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func resume(_ id: String) async {
        resuming = true
        defer { resuming = false }
        do {
            _ = try await store.request("/jobs/\(id)/resume", method: "POST", body: [:])
            refresh += 1
        } catch { issue = error.localizedDescription }
    }
}

private struct BankProvider: View {
    @Environment(BudgetStore.self) private var store
    let lunchFlow: Bool
    let statusVersion: Int
    @State private var revision = 0
    private var name: String { lunchFlow ? "Lunch Flow" : "SimpleFIN" }
    private var endpoint: String { lunchFlow ? "/connection/lunchflow" : "/connection" }
    @State private var current: JSON = .null
    @State private var token = ""
    @State private var issue: String?
    @State private var busy = false
    @State private var managing = false
    @State private var disconnecting = false

    var body: some View {
        Section {
            if current.isNull {
                if issue == nil { ProgressView("Checking connection") }
            } else if current["connected"].bool {
                LabeledContent("Status", value: current["status"].string.capitalized)
                if let last = lastSync {
                    LabeledContent("Last Sync", value: last.formatted(date: .abbreviated, time: .shortened))
                }
                if !current["error"].string.isEmpty { Text(current["error"].string).foregroundStyle(.secondary) }
                if store.isOwner {
                    if !current["selected"].array.isEmpty {
                        Button("Sync Now", systemImage: "arrow.clockwise") {
                            Task { await mutate("/refresh", payload: [:]) }
                        }.disabled(current["status"].string == "syncing")
                    }
                    Button(
                        current["selected"].array.isEmpty ? "Choose Accounts" : "Manage Accounts",
                        systemImage: "checklist"
                    ) {
                        managing = true
                    }
                    Button("Disconnect", role: .destructive) { disconnecting = true }
                }
                ProviderHistory(
                    slot: lunchFlow ? 2 : 1, connectionError: current["error"].string,
                    revision: revision + statusVersion, updateStatus: load
                )
                .id(current["generation"])
            } else if !store.isOwner {
                Text("The household owner can connect \(name).").foregroundStyle(.secondary)
            } else if lunchFlow {
                if current["platform"].string == "oauth" {
                    Button("Connect Lunch Flow", systemImage: "arrow.up.forward.app") {
                        Task { await authorize() }
                    }
                } else {
                    Text("Lunch Flow isn’t available on this service yet.").foregroundStyle(.secondary)
                }
            } else {
                Link("Create a Setup Token", destination: URL(string: "https://bridge.simplefin.org/simplefin/create")!)
                SecureField("SimpleFIN Setup Token", text: $token)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                Button("Connect SimpleFIN") {
                    let secret = token.trimmingCharacters(in: .whitespacesAndNewlines)
                    token = ""
                    Task { await mutate("", payload: ["token": .string(secret)], manage: true) }
                }.disabled(token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || token.count > 8000)
            }
            if busy { ProgressView() }
            if let issue {
                Text(issue).foregroundStyle(.secondary)
                Button("Check Status") { Task { await load() } }
            }
        } header: {
            Label(name, systemImage: "building.columns")
        } footer: {
            if !current["connected"].bool && store.isOwner {
                Text("Choose the accounts to sync after connecting. Provider fees may apply.")
            }
        }
        .disabled(busy || !store.online)
        .task(id: statusVersion) { await load() }
        .sheet(isPresented: $managing) {
            BankSelection(name: name, endpoint: endpoint, initial: current, store: store) {
                Task {
                    await load()
                    revision += 1
                }
            }
        }
        .alert("Disconnect \(name)?", isPresented: $disconnecting) {
            Button("Disconnect", role: .destructive) { Task { await mutate("", payload: nil) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Imported records stay in Budget. To revoke provider access, also disconnect in \(name).")
        }
    }

    private var lastSync: Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: current["lastSuccess"].string)
    }

    private func load() async {
        guard !busy else { return }
        issue = nil
        do {
            let status = try await store.request(endpoint)
            if !busy && !Task.isCancelled { current = status }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func authorize() async {
        guard !busy, store.isOwner else { return }
        let scope = store.scope
        busy = true
        issue = nil
        defer { busy = false }
        do {
            let link = try await store.request(endpoint + "/authorize", method: "POST", body: ["native": true])
            let response = try await BudgetSignIn().authorizeLunchFlow(link["url"].string)
            guard scope == store.scope, store.isOwner else {
                throw BudgetFailure("The active household changed. Start again.")
            }
            current = try await store.request(endpoint + "/accept?" + response)
            managing = true
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            return
        } catch {
            issue = error.localizedDescription
            if scope == store.scope, let result = try? await store.request(endpoint) { current = result }
        }
    }

    private func mutate(_ path: String, payload: JSON?, manage: Bool = false) async {
        guard !busy, store.isOwner else { return }
        let scope = store.scope
        busy = true
        issue = nil
        defer { busy = false }
        do {
            let status = try await store.request(
                endpoint + path, method: payload == nil ? "DELETE" : "POST", body: payload)
            if !status["jobId"].isNull { current = try await store.request(endpoint) } else { current = status }
            managing = manage
            revision += 1
        } catch {
            issue = error.localizedDescription
            if scope == store.scope, let status = try? await store.request(endpoint) { current = status }
        }
    }
}

private struct BankSelection: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let name: String
    let endpoint: String
    let onSave: () -> Void
    @State private var selected: Set<String>
    @State private var links: [String: String]
    @State private var status: JSON
    @State private var start: Date
    @State private var issue: String?
    @State private var busy = false
    @State private var confirm = false

    init(name: String, endpoint: String, initial: JSON, store: BudgetStore, onSave: @escaping () -> Void) {
        self.name = name
        self.endpoint = endpoint
        self.onSave = onSave
        _status = State(initialValue: initial)
        let options = initial["accounts"].array
        _selected = State(initialValue: Set(initial["selected"].array.map(\.string)).intersection(options.map(\.id)))
        var mappings = initial["mappings"].object.mapValues(\.string)
        for account in store.data["accounts"].array where !account["providerId"].string.isEmpty {
            mappings[account["providerId"].string] = account.id
        }
        _links = State(initialValue: mappings)
        let first = initial["firstDay"].string
        _start = State(initialValue: dayDate(first.isEmpty ? shifted(store.today, by: -90) : first))
    }

    private var duplicates: Bool {
        let destinations = selected.compactMap { links[$0] }.filter { !$0.isEmpty }
        return Set(destinations).count < destinations.count
    }
    private var removed: Int {
        Set(status["selected"].array.map(\.string)).subtracting(selected).count
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker(
                        "Import From", selection: $start, in: dayDate("1970-01-03")...dayDate(store.today),
                        displayedComponents: .date)
                    Button("Refresh Account List", systemImage: "arrow.clockwise") {
                        Task { await update(discover: true) }
                    }
                } footer: {
                    Text(
                        "Choose an existing account to keep its history together. The bank controls imported amounts, balances and dates."
                    )
                }
                Section(name) {
                    if status["accounts"].array.isEmpty {
                        Text("No accounts found. Review your bank permissions and refresh the list.").foregroundStyle(
                            .secondary)
                    }
                    ForEach(status["accounts"].array) { account in
                        choice(account)
                    }
                }
                Section {
                    if removed > 0 {
                        Text(
                            "Sync will stop for \(removed) previously linked account(s). Their transactions will stay in Budget."
                        )
                    }
                    if duplicates {
                        Text("Choose different destinations for the selected accounts.").foregroundStyle(.red)
                    }
                    if selected.count > 20 && name == "Lunch Flow" {
                        Text("Select up to 20 Lunch Flow accounts.").foregroundStyle(.red)
                    }
                    if let issue { Text(issue).foregroundStyle(.red) }
                    if busy { ProgressView() }
                }
            }
            .disabled(busy || !store.online)
            .navigationTitle("Choose Accounts").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        if removed > 0 { confirm = true } else { Task { await update() } }
                    }.disabled(
                        busy || duplicates || !store.online || !store.isOwner
                            || (name == "Lunch Flow" && selected.count > 20))
                }
            }
            .interactiveDismissDisabled(busy)
            .alert("Stop syncing deselected accounts?", isPresented: $confirm) {
                Button("Save Selection") { Task { await update() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your previous transactions will remain in Budget.")
            }
        }
    }

    @ViewBuilder private func choice(_ account: JSON) -> some View {
        let id = account.id
        let currency = account["currency"].string
        let known = store.data["accounts"].array.first { $0["providerId"].string == id }
        VStack(alignment: .leading, spacing: 6) {
            Toggle(
                isOn: Binding(
                    get: { selected.contains(id) },
                    set: { active in
                        if active { selected.insert(id) } else { selected.remove(id) }
                    })
            ) {
                VStack(alignment: .leading) {
                    Text(account["name"].string.isEmpty ? "Bank Account" : account["name"].string)
                    Text("\(account["institution"].string) · \(currency)").font(.subheadline).foregroundStyle(
                        .secondary)
                }
            }
            if selected.contains(id) {
                if let known {
                    LabeledContent("Linked to", value: known["name"].string)
                } else {
                    Picker("Import Into", selection: Binding(get: { links[id] ?? "" }, set: { links[id] = $0 })) {
                        Text("New Account").tag("")
                        ForEach(
                            store.data["accounts"].array.filter {
                                $0["currency"].string == currency && !$0["archived"].bool
                                    && !selected.contains($0["providerId"].string)
                            }
                        ) { target in
                            Text(target["name"].string).tag(target.id)
                        }
                    }
                }
            }
        }
    }

    private func update(discover: Bool = false) async {
        guard !busy, store.isOwner else { return }
        busy = true
        issue = nil
        defer { busy = false }
        do {
            if discover {
                status = try await store.request(endpoint + "/discover", method: "POST", body: [:])
                selected.formIntersection(status["accounts"].array.map(\.id))
                for account in store.data["accounts"].array where !account["providerId"].string.isEmpty {
                    links[account["providerId"].string] = account.id
                }
            } else {
                let mapping = links.filter { selected.contains($0.key) }.mapValues(JSON.string)
                _ = try await store.request(
                    endpoint + "/select", method: "POST",
                    body: [
                        "generation": status["generation"], "start": .string(isoDay(start)),
                        "accountIds": .array(selected.sorted().map(JSON.string)), "mapping": .object(mapping),
                    ])
                onSave()
                dismiss()
            }
        } catch { issue = error.localizedDescription }
    }
}
