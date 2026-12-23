import SwiftUI
import UniformTypeIdentifiers

private let accessNames = [
    "budget:read": "Read household records",
    "transactions:write": "Edit transactions",
    "rules:write": "Edit rules",
    "targets:write": "Edit budget limits",
    "schedules:write": "Edit scheduled payments",
]

struct AssistantConnections: View {
    @Environment(BudgetStore.self) private var store
    @State private var status: JSON = .null
    @State private var message: String?
    @State private var busy = false
    @State private var creating = false
    @State private var revoke: JSON?

    var body: some View {
        List {
            if !store.online {
                ContentUnavailableView(
                    "You’re Offline", systemImage: "wifi.slash",
                    description: Text("Reconnect to check assistant access."))
            } else {
                if let message {
                    Section {
                        Text(message).foregroundStyle(.secondary)
                        Button("Refresh") { Task { await reload() } }
                    }
                }
                if status.isNull && busy { ProgressView("Loading connections") }
                Section {
                    ForEach(status["grants"].array) { item in
                        DisclosureGroup(item["label"].string) {
                            ForEach(item["scopes"].string.split(separator: " ").map(String.init), id: \.self) { scope in
                                Label(accessNames[scope] ?? scope, systemImage: "checkmark")
                            }
                            LabeledContent("Expires", value: settingsDate(item["expires"]))
                            if !item["last_used"].isNull {
                                LabeledContent("Last Used", value: settingsDate(item["last_used"]))
                            }
                            Button("Revoke Access", role: .destructive) { revoke = item }
                        }
                    }
                    if !status.isNull && status["grants"].array.isEmpty {
                        Text("No assistants have access.").foregroundStyle(.secondary)
                    }
                    Button("Create Token", systemImage: "key") { creating = true }
                } header: {
                    Text("Connections")
                } footer: {
                    Text(
                        "Access applies only to \(store.data["settings"]["name"].string). Revoking a token stops future requests."
                    )
                }
                .disabled(busy)
                Section {
                    Text("https://budget.phooey.foo/mcp").textSelection(.enabled)
                } header: {
                    Text("MCP Server")
                } footer: {
                    Text(
                        "Add this address in your assistant. For OAuth, approve the connection in the browser window opened by your assistant."
                    )
                }
                if !status["audit"].array.isEmpty {
                    let activity = status["audit"].array
                    Section("Recent activity") {
                        ForEach(activity.indices, id: \.self) { index in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(activity[index]["label"].string)
                                Text(activity[index]["operation"].string).font(.subheadline)
                                Text(settingsDate(activity[index]["occurred"])).font(.caption).foregroundStyle(
                                    .secondary)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Assistant Access")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.online) { await reload() }
        .refreshable { await reload() }
        .sheet(isPresented: $creating, onDismiss: { Task { await reload() } }) { NewAssistantToken() }
        .alert(
            "Revoke Access?", isPresented: Binding(get: { revoke != nil }, set: { if !$0 { revoke = nil } }),
            presenting: revoke
        ) { item in
            Button("Revoke", role: .destructive) { Task { await reload(removing: item.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { item in
            Text("\(item["label"].string) will lose access to this household immediately.")
        }
    }

    private func reload(removing id: String? = nil) async {
        guard !busy && !store.isDemo && store.online else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            if let id {
                _ = try await store.request(
                    "/connections", method: "POST", body: ["action": "revoke", "id": .string(id)])
            }
            status = try await store.request("/connections")
        } catch { if !Task.isCancelled { message = error.localizedDescription } }
    }
}

private struct NewAssistantToken: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var scopes = Set<String>()
    @State private var name = ""
    @State private var duration = "90"
    private var days: Int? {
        guard let value = Int(duration), (1...365).contains(value) else { return nil }
        return value
    }
    @State private var secret = ""
    @State private var copied = false
    @State private var error: String?
    @State private var busy = false
    @State private var creating = false

    var body: some View {
        NavigationStack {
            Form {
                if secret.isEmpty {
                    Section {
                        TextField("Assistant Name", text: $name)
                        LabeledContent("Expires in days") {
                            TextField("1–365", text: $duration)
                                .keyboardType(.numberPad)
                                .multilineTextAlignment(.trailing)
                                .accessibilityLabel("Expires in days")
                        }
                        if days == nil {
                            Text("Enter 1 to 365 days.").foregroundStyle(.secondary)
                        }
                    } footer: {
                        Text(
                            "This token can read every financial record in \(store.data["settings"]["name"].string). Give it only to an assistant you trust."
                        )
                    }
                    if store.canEdit {
                        Section {
                            ForEach(
                                ["transactions:write", "rules:write", "targets:write", "schedules:write"], id: \.self
                            ) { scope in
                                Toggle(
                                    accessNames[scope] ?? scope,
                                    isOn: Binding(
                                        get: { scopes.contains(scope) },
                                        set: { enabled in
                                            if enabled { scopes.insert(scope) } else { scopes.remove(scope) }
                                        }))
                            }
                        } header: {
                            Text("Allow additional actions")
                        } footer: {
                            Text("These permissions allow bulk edits without further confirmation. Editing transactions includes moving them to the trash.")
                        }
                    }
                    Section {
                        Button("Create Token") { creating = true }
                            .disabled(
                                name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.count > 80
                                    || days == nil || !store.online || busy)
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                } else {
                    Section {
                        Text(secret).font(.body.monospaced()).privacySensitive().textSelection(.enabled)
                            .blur(radius: phase == .active ? 0 : 16)
                        Button(copied ? "Copied" : "Copy Token", systemImage: copied ? "checkmark" : "doc.on.doc") {
                            UIPasteboard.general.setItems(
                                [[UTType.utf8PlainText.identifier: secret]],
                                options: [
                                    .localOnly: true, .expirationDate: Date().addingTimeInterval(120),
                                ])
                            copied = true
                        }
                    } footer: {
                        Text(
                            "Save this private token now. It won’t appear again. The Copy Token button keeps it on this device’s clipboard for two minutes."
                        )
                    }
                }
            }
            .navigationTitle(secret.isEmpty ? "New Token" : "Save Your Token").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(secret.isEmpty ? "Cancel" : "Done") {
                        secret = ""
                        dismiss()
                    }.disabled(busy)
                }
            }
            .interactiveDismissDisabled(busy || !secret.isEmpty)
            .alert("Allow \(name) to access your household?", isPresented: $creating) {
                Button("Create Token") { Task { await create() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Access lasts for \(duration) days unless you revoke it earlier.")
            }
        }
    }

    private func create() async {
        guard !busy, store.online, let days else { return }
        busy = true
        defer { busy = false }
        do {
            let response = try await store.request(
                "/connections", method: "POST",
                body: [
                    "action": "create", "label": .string(name), "days": .int(days),
                    "scopes": .array(store.canEdit ? scopes.sorted().map(JSON.string) : []),
                ])
            guard !response["token"].string.isEmpty else {
                throw BudgetFailure("No token was returned. Review your connections before retrying.")
            }
            secret = response["token"].string
        } catch { self.error = error.localizedDescription }
    }
}
