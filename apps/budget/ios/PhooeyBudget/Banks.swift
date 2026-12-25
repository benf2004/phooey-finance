import SwiftUI

struct BankConnections: View {
    @Environment(BudgetStore.self) private var store
    @State private var revision = 0

    var body: some View {
        List {
            if !store.online {
                ContentUnavailableView(
                    "You’re Offline", systemImage: "wifi.slash", description: Text("Reconnect to check for updates."))
            } else {
                SimpleFINConnection(statusVersion: revision)
            }
        }
        .navigationTitle("Bank Connections")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { revision += 1 }
    }
}

private struct ProviderHistory: View {
    @Environment(BudgetStore.self) private var store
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
        }.task(id: "\(store.scope)-\(revision)-\(refresh)") { await monitor() }
    }

    private func jobRow(_ job: JSON, latest: Bool) -> some View {
        let error = job["error"].string
        let status = job["status"].string
        let waiting = job["retryAt"].int > 0
        let label = waiting ? "Waiting" : (status == "complete" && !error.isEmpty ? "Partial" : status.capitalized)
        return VStack(alignment: .leading, spacing: 6) {
            LabeledContent(latest ? "Latest Sync" : "Sync", value: label)
            Text(settingsDate(job["updated"])).font(.subheadline).foregroundStyle(Color("SupportingText"))
            if job["totalBatches"].int > 1 {
                Text("\(job["completedBatches"].int) of \(job["totalBatches"].int) batches complete · \(job["processed"].int) rows processed")
                    .font(.subheadline).monospacedDigit()
            } else if job["total"].int > 0 {
                Text("\(job["processed"].int) of \(job["total"].int) records").font(.subheadline).monospacedDigit()
            }
            if !error.isEmpty && (!latest || error != connectionError) { Text(error).font(.subheadline) }
            if waiting {
                Text("Budget will retry automatically at \(settingsDate(job["retryAt"])).").font(.subheadline)
            }
            if store.isOwner && ["paused", "failed"].contains(status) {
                Button("Resume Sync") { Task { await resume(job.id) } }.buttonStyle(.borderless).disabled(resuming)
            }
        }.padding(.vertical, 4)
    }

    private func monitor() async {
        guard store.online else { return }
        issue = nil
        do {
            repeat {
                let updated = try await store.request("/jobs?kind=sync")["jobs"].array
                try Task.checkCancellation()
                let changed = jobs != updated
                let running = updated.contains { ["running", "queued"].contains($0["status"].string) }
                jobs = updated
                if changed {
                    if !running { await updateStatus() }
                    await store.refresh()
                }
                if !running { return }
                let wait = (updated.first?["retryAt"].double ?? 0) - Date().timeIntervalSince1970
                try await Task.sleep(for: .seconds(max(3, min(wait, 60))))
            } while !Task.isCancelled
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func resume(_ id: String) async {
        resuming = true
        defer { resuming = false }
        do {
            _ = try await store.request("/jobs/\(id)/resume", method: "POST", body: [:])
            await updateStatus()
            refresh += 1
        } catch { issue = error.localizedDescription }
    }
}

private struct SimpleFINConnection: View {
    @Environment(BudgetStore.self) private var store
    let statusVersion: Int
    @State private var revision = 0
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
                        if current["syncHoursUtc"].array.count == 2 {
                            schedulePicker(0)
                            schedulePicker(1)
                            Text("Local time, saved in UTC. Choose the same hour twice for one daily sync.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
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
                    connectionError: current["error"].string,
                    revision: revision + statusVersion, updateStatus: load
                )
                .id(current["generation"])
            } else if !store.isOwner {
                Text("Ask the owner to connect SimpleFIN.").foregroundStyle(.secondary)
            } else {
                Link("Create Setup Token", destination: URL(string: "https://bridge.simplefin.org/simplefin/create")!)
                if !store.server.isHosted {
                    Text("Budget sends your SimpleFIN credentials to \(store.server.base).")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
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
            Label("SimpleFIN", systemImage: "building.columns")
        } footer: {
            if !current["connected"].bool && store.isOwner {
                Text("Use your own separately billed SimpleFIN subscription. Choose accounts after connecting.")
                if store.server.isHosted {
                    Text("Managed bank sync is unavailable. It would cost $5/year for up to two connections across your subscription, plus $5/year for each additional connection. One bank login counts once, even if it covers several accounts.")
                }
            }
        }
        .disabled(busy || !store.online)
        .task(id: statusVersion) { await load() }
        .sheet(isPresented: $managing) {
            BankSelection(initial: current, store: store) {
                Task {
                    await load()
                    revision += 1
                }
            }
        }
        .alert("Disconnect SimpleFIN?", isPresented: $disconnecting) {
            Button("Disconnect", role: .destructive) { Task { await mutate("", payload: nil) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Imports stay in Budget. Also disconnect in SimpleFIN to revoke access.")
        }
    }

    private func schedulePicker(_ index: Int) -> some View {
        let hours = current["syncHoursUtc"].array
        let generation = current["generation"]
        let midnight = floor(Date().timeIntervalSince1970 / 86400) * 86400
        return Picker(index == 0 ? "First Sync" : "Second Sync", selection: Binding(
            get: { hours[index].int },
            set: { value in
                var next = hours
                next[index] = .int(value)
                Task {
                    await mutate("/schedule", payload: ["generation": generation, "syncHoursUtc": .array(next)])
                }
            }
        )) {
            ForEach(0..<24, id: \.self) { hour in
                Text(Date(timeIntervalSince1970: midnight + Double(hour * 3600)), style: .time).tag(hour)
            }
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
            let status = try await store.request("/connection")
            if !busy && !Task.isCancelled { current = status }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
    }

    private func mutate(_ path: String, payload: JSON?, manage: Bool = false) async {
        guard !busy, store.isOwner, store.server.isHosted else { return }
        let scope = store.scope
        busy = true
        issue = nil
        defer { busy = false }
        do {
            let status = try await store.request(
                "/connection" + path, method: payload == nil ? "DELETE" : "POST", body: payload)
            if !status["jobId"].isNull { current = try await store.request("/connection") } else { current = status }
            managing = manage
            revision += 1
        } catch {
            issue = error.localizedDescription
            if scope == store.scope, let status = try? await store.request("/connection") { current = status }
        }
    }
}

private struct BankSelection: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let onSave: () -> Void
    @State private var selected: Set<String>
    @State private var links: [String: String]
    @State private var status: JSON
    @State private var start: Date
    @State private var issue: String?
    @State private var busy = false
    @State private var confirm = false

    init(initial: JSON, store: BudgetStore, onSave: @escaping () -> Void) {
        self.onSave = onSave
        _status = State(initialValue: initial)
        let options = initial["accounts"].array
        _selected = State(initialValue: Set(initial["selected"].array.map(\.string)).intersection(options.map(\.id)))
        // An unimported account has a reserved ID but no picker option yet.
        let destinations = Set(store.data["accounts"].array.map(\.id))
        var mappings = initial["mappings"].object.mapValues(\.string).filter { destinations.contains($0.value) }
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
                    Button("Refresh Accounts", systemImage: "arrow.clockwise") {
                        Task { await update(discover: true) }
                    }
                } footer: {
                    Text(
                        "Choose an existing account to keep its history. Budget imports up to 44 days at a time and resumes automatically after a request limit."
                    )
                }
                Section("SimpleFIN") {
                    if status["accounts"].array.isEmpty {
                        Text("No accounts found. Check bank permissions and refresh.").foregroundStyle(
                            .secondary)
                    }
                    ForEach(status["accounts"].array) { account in
                        choice(account)
                    }
                }
                Section {
                    if removed > 0 {
                        Text(
                            "^[\(removed) account](inflect: true) will stop syncing. Transactions stay in Budget."
                        )
                    }
                    if duplicates {
                        Text("Choose a separate destination for each account.").foregroundStyle(.red)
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
                    }.disabled(busy || duplicates || !store.online || !store.isOwner)
                }
            }
            .interactiveDismissDisabled(busy)
            .alert("Stop syncing deselected accounts?", isPresented: $confirm) {
                Button("Save Selection") { Task { await update() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Past transactions stay in Budget.")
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
                status = try await store.request("/connection/discover", method: "POST", body: [:])
                selected.formIntersection(status["accounts"].array.map(\.id))
                for account in store.data["accounts"].array where !account["providerId"].string.isEmpty {
                    links[account["providerId"].string] = account.id
                }
            } else {
                let mapping = links.filter { selected.contains($0.key) }.mapValues(JSON.string)
                _ = try await store.request(
                    "/connection/select", method: "POST",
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
