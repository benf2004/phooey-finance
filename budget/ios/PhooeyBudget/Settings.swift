import Foundation
import SwiftUI

@MainActor
func preferenceKey(_ store: BudgetStore, _ field: String) -> String {
    "prefs.\(store.scope).\(field)"
}

@MainActor
func preferenceValue(_ store: BudgetStore, _ field: String) -> String {
    UserDefaults.standard.string(forKey: preferenceKey(store, field)) ?? ""
}

@MainActor
func hostedAccountURL(_ store: BudgetStore) -> URL? {
    guard store.session["hosted"].bool else { return nil }
    let configured = store.session["accountUrl"].string
    let legacy = store.session["portal"].string
    let suffix = store.session["budgetOnly"].bool ? "/cloud/signup/budget-email" : "/cloud/account"
    let raw = configured.isEmpty ? (legacy.isEmpty ? BudgetServer.hostedAccountOrigin : legacy) + suffix : configured
    guard let url = URL(string: raw), url.scheme == "https",
        ["account.phooey.foo", "finance.phooey.foo"].contains(url.host ?? ""),
        url.user == nil, url.password == nil, url.port == nil
    else { return nil }
    return url
}

struct HouseholdSettings: View {
    @Environment(BudgetStore.self) private var store
    @State private var showCalendar = false

    var body: some View {
        List {
            Section {
                NavigationLink {
                    HouseholdProfile(initial: store.data["settings"])
                } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(store.data["settings"]["name"].string).font(.title3.weight(.semibold))
                            Text(
                                "\(store.session["name"].string) · \(store.household["role"].string.capitalized)"
                            )
                            .font(.subheadline).foregroundStyle(.secondary)
                        }
                    } icon: {
                        Image(systemName: "house.circle.fill").font(.title).foregroundStyle(.tint)
                    }.padding(.vertical, 4)
                }
                .accessibilityHint("Opens household details.")
                if store.canEdit {
                    Button {
                        showCalendar = true
                    } label: {
                        Label("Period & Accounts", systemImage: "calendar")
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .disabled(!store.online)
                }
                NavigationLink {
                    HouseholdSharing()
                } label: {
                    Label("Members & Invitations", systemImage: "person.2")
                }
            } footer: {
                if !store.online {
                    Text("Reconnect to manage your household and services.")
                }
            }

            Section("On this device") {
                NavigationLink {
                    PersonalPreferences()
                } label: {
                    Label("Preferences", systemImage: "slider.horizontal.3")
                }
                NavigationLink {
                    WidgetSettings()
                } label: {
                    Label("Widgets", systemImage: "rectangle.3.group")
                }
                NavigationLink {
                    ReminderPreferences()
                } label: {
                    Label("Reminders", systemImage: "bell")
                }
            }

            Section("Data & connections") {
                NavigationLink {
                    FileCenter()
                } label: {
                    Label("Import & Export", systemImage: "arrow.up.arrow.down")
                }
                NavigationLink {
                    BankConnections()
                } label: {
                    Label("Bank Connections", systemImage: "building.columns")
                }
                NavigationLink {
                    AssistantConnections()
                } label: {
                    Label("Assistant Access", systemImage: "link")
                }
                if store.isOwner {
                    NavigationLink {
                        HouseholdDataControls()
                    } label: {
                        Label("Household Data", systemImage: "externaldrive")
                    }
                }
            }

            Section {
                if !store.server.isHosted {
                    LabeledContent("Budget Server", value: store.server.base).textSelection(.enabled)
                } else if let portal = hostedAccountURL(store) {
                    Link(destination: portal) {
                        Label(store.session["budgetOnly"].bool ? "Budget Sign-In" : "Phooey Account", systemImage: "person.crop.circle")
                    }
                }
                Link(destination: URL(string: "https://github.com/benf2004/phooey-finance")!) {
                    Label("Source Code", systemImage: "chevron.left.forwardslash.chevron.right")
                }
                Link(destination: URL(string: store.server.base + "/LICENSE.txt")!) {
                    Label("License", systemImage: "doc.text")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(16)
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showCalendar) { PlanConfiguration(store: store) }
    }
}

private struct PersonalPreferences: View {
    @AppStorage("budgetAppearance") private var appearance = "system"
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0

    private func value(_ key: String) -> Binding<String> {
        Binding {
            _ = revision
            return preferenceValue(store, key)
        } set: { newValue in
            UserDefaults.standard.set(newValue, forKey: preferenceKey(store, key))
            revision &+= 1
        }
    }

    private func flag(_ key: String, enabled: String, disabled: String) -> Binding<Bool> {
        let setting = value(key)
        return Binding(
            get: { setting.wrappedValue == enabled },
            set: { setting.wrappedValue = $0 ? enabled : disabled })
    }

    var body: some View {
        Form {
            Section {
                Picker("Appearance", selection: $appearance) {
                    Text("System").tag("system")
                    Text("Light").tag("light")
                    Text("Dark").tag("dark")
                }
            }
            Section("Transactions") {
                Picker("Default Account", selection: value("account")) {
                    Text("First Available").tag("")
                    ForEach(store.data["accounts"].array.filter { !$0["archived"].bool }) { account in
                        Text("\(account["name"].string) · \(account["currency"].string)").tag(account.id)
                    }
                    let selected = preferenceValue(store, "account")
                    if !selected.isEmpty && (store.account(selected).isNull || store.account(selected)["archived"].bool)
                    {
                        Text("Unavailable").tag(selected)
                    }
                }
                Picker("Payment Method", selection: value("payment")) {
                    Text("Ask Each Time").tag("")
                    Text("Cash").tag("Cash")
                    Text("Card").tag("Card")
                    Text("Direct Debit").tag("Direct debit")
                }
                Toggle("Show Extra Fields", isOn: flag("fields", enabled: "show", disabled: ""))
            }
            Section {
                Toggle("Show Archived Accounts", isOn: flag("archive", enabled: "", disabled: "hide"))
                Toggle("Compact Rows", isOn: flag("density", enabled: "compact", disabled: ""))
            } header: {
                Text("Lists")
            }
            Section {
                Picker("Dates & Numbers", selection: value("language")) {
                    Text("Device Default").tag("")
                    ForEach(["en-US", "en-GB", "de-DE", "fr-FR", "es-ES", "ja-JP"], id: \.self) { language in
                        Text(Locale.current.localizedString(forIdentifier: language) ?? language).tag(language)
                    }
                }
                Picker("Currency display", selection: value("currency")) {
                    Text("Symbol").tag("")
                    Text("Currency Code").tag("code")
                }
            } header: {
                Text("Formatting")
            } footer: {
                Text("Saved on this device for this household.")
            }
        }
        .scrollContentBackground(.hidden)
        .background(Color.budgetCanvas)
        .listSectionSpacing(16)
        .navigationTitle("Preferences")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct HouseholdProfile: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let initial: JSON
    @State private var draft: JSON
    @State private var alert: String?
    @State private var saving = false

    init(initial: JSON) {
        self.initial = initial
        _draft = State(initialValue: initial)
    }

    private func field(_ key: String) -> Binding<String> {
        Binding(get: { draft[key].string }, set: { draft[key] = .string($0) })
    }
    private var locked: Bool {
        ["targets", "overrides", "bills", "goals", "funding", "envelopes", "projects"]
            .contains { !store.data[$0].array.isEmpty }
    }
    private var zones: [String] {
        Array(Set(TimeZone.knownTimeZoneIdentifiers + ["UTC", draft["timeZone"].string])).sorted()
    }
    private var currencies: [String] {
        Array(Set(Locale.Currency.isoCurrencies.map(\.identifier) + [draft["currency"].string])).sorted()
    }

    var body: some View {
        Form {
            Section {
                TextField("Household Name", text: field("name")).textContentType(.name)
                Picker("Time Zone", selection: field("timeZone")) {
                    ForEach(zones, id: \.self) { zone in
                        Text(zone.replacingOccurrences(of: "_", with: " ")).tag(zone)
                    }
                }.pickerStyle(.navigationLink)
                Picker("Planning Currency", selection: field("currency")) {
                    ForEach(currencies, id: \.self) { currency in
                        Text("\(currency) · \(Locale.current.localizedString(forCurrencyCode: currency) ?? currency)")
                            .tag(currency)
                    }
                }.pickerStyle(.navigationLink).disabled(locked)
            } footer: {
                Text(
                    locked
                        ? "Plans use this currency. Other currencies stay separate."
                        : "Everyone shares the planning currency and time zone.")
            }.disabled(!store.canEdit || saving || !store.online)
            if store.canEdit {
                Section {
                    Button("Save Changes") {
                        Task {
                            saving = true
                            defer { saving = false }
                            do {
                                guard initial == store.data["settings"] else {
                                    throw BudgetFailure(
                                        "Household settings changed. Reopen to review.")
                                }
                                try await store.save(["kind": "settings", "value": draft])
                                dismiss()
                            } catch { alert = error.localizedDescription }
                        }
                    }
                    .disabled(
                        saving || !store.online || draft == initial
                            || draft["name"].string.trimmingCharacters(in: .whitespaces).isEmpty
                            || draft["name"].string.count > 70)
                    if let alert { Text(alert).foregroundStyle(.red) }
                }
            }
        }
        .navigationTitle("Household Details")
    }
}

private struct HouseholdSharing: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var people: [JSON] = []
    @State private var invitations: [JSON] = []
    @State private var message: String?
    @State private var busy = false
    @State private var inviting = false
    @State private var change: Change?

    private struct Change: Identifiable {
        let id = UUID()
        let label: String
        let explanation: String
        let path: String
        let method: String
        var payload: JSON = [:]
        var destructive = true
    }

    var body: some View {
        List {
            Section {
                if store.isOwner {
                    Button("Invite Member", systemImage: "person.badge.plus") { inviting = true }
                        .disabled(busy || !store.online)
                } else {
                    LabeledContent("Your Access", value: store.household["role"].string.capitalized)
                }
            } footer: {
                Text("Members see all accounts, balances, transactions and reports.")
            }
            if let message {
                Section {
                    Text(message).foregroundStyle(.secondary)
                    if store.online { Button("Try Again") { Task { await reload() } } }
                }
            }
            if store.isOwner {
                Section("Members") {
                    ForEach(people) { member in
                        HStack {
                            VStack(alignment: .leading) {
                                Text(member.id == store.session["userId"].string ? "You" : member["name"].string)
                                Text(member["role"].string.capitalized).font(.subheadline).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if member["role"].string != "owner" {
                                Menu {
                                    let next = member["role"].string == "editor" ? "viewer" : "editor"
                                    Button("Make \(next.capitalized)") {
                                        change = Change(
                                            label: "Change \(member["name"].string) to \(next.capitalized)?",
                                            explanation: next == "viewer"
                                                ? "Editing access ends immediately."
                                                : "They can edit shared records and import statements.",
                                            path: "/members/" + member.id, method: "PATCH",
                                            payload: ["role": .string(next)], destructive: false)
                                    }
                                    Button("Remove Member", role: .destructive) {
                                        change = Change(
                                            label: "Remove \(member["name"].string)?",
                                            explanation: "Access ends. Past entries stay.",
                                            path: "/members/" + member.id, method: "DELETE")
                                    }
                                } label: {
                                    Label("Manage \(member["name"].string)", systemImage: "ellipsis.circle").labelStyle(
                                        .iconOnly
                                    ).frame(minWidth: 44, minHeight: 44)
                                }
                            }
                        }
                    }
                    if busy && people.isEmpty { ProgressView("Loading members") }
                }.disabled(busy || !store.online)
                if !invitations.isEmpty {
                    Section("Pending invitations") {
                        ForEach(invitations) { invite in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(store.server.isHosted ? invite["recipient"].string : "Private invitation link")
                                Text(
                                    "\(invite["role"].string.capitalized) · Expires \(settingsDate(invite["expires"]))"
                                )
                                .font(.subheadline).foregroundStyle(.secondary)
                                Button("Revoke Invitation", role: .destructive) {
                                    change = Change(
                                        label: "Revoke Invitation?",
                                        explanation: "The link stops working immediately.",
                                        path: "/invitations/" + invite.id, method: "DELETE")
                                }.disabled(busy || !store.online)
                            }
                        }
                    }
                }
            } else {
                Button("Leave Household", role: .destructive) {
                    change = Change(
                        label: "Leave Household?", explanation: "You’ll lose access to all household records.",
                        path: "/leave", method: "POST")
                }.disabled(!store.online || busy || !store.entries.isEmpty)
                if !store.entries.isEmpty {
                    Text("Sync or discard pending entries before leaving.").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Members & Invitations")
        .task(id: store.online) { await reload() }
        .refreshable { await reload() }
        .sheet(isPresented: $inviting, onDismiss: { Task { await reload() } }) { InviteMember() }
        .alert(
            change?.label ?? "", isPresented: Binding(get: { change != nil }, set: { if !$0 { change = nil } }),
            presenting: change
        ) { decision in
            Button(decision.destructive ? "Confirm" : "Change Role", role: decision.destructive ? .destructive : nil) {
                Task { await reload(decision) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { decision in
            Text(decision.explanation)
        }
    }

    private func reload(_ decision: Change? = nil) async {
        guard !busy else { return }
        guard store.online else {
            message = "Reconnect to manage household access."
            return
        }
        busy = true
        defer { busy = false }
        message = nil
        do {
            if let decision {
                _ = try await store.request(decision.path, method: decision.method, body: decision.payload)
                if decision.path == "/leave" {
                    await store.refresh()
                    dismiss()
                    return
                }
            }
            guard store.isOwner else { return }
            people = try await store.request("/members").array
            invitations = try await store.request("/invitations").array
        } catch { message = error.localizedDescription }
    }
}

private struct InviteMember: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var role = "viewer"
    @State private var send = false
    @State private var busy = false
    @State private var alert: String?
    @State private var response: JSON = .null

    var body: some View {
        NavigationStack {
            Form {
                if let url = URL(string: response["url"].string),
                    url.absoluteString.hasPrefix(store.server.base + "/#invite=")
                {
                    Section {
                        if !store.server.isHosted {
                            Text("Anyone with the link can join. Share privately with one person.")
                        } else {
                            Text(
                                response["delivery"].string == "sent"
                                    ? "Sent to \(email)."
                                    : response["delivery"].string == "failed"
                                        ? "Email failed. Share the link with \(email)."
                                        : "Share this link privately with \(email).")
                        }
                        ShareLink(item: url) { Label("Share Invitation", systemImage: "square.and.arrow.up") }
                    } footer: {
                        Text(
                            "This one-time link expires in 24 hours. Save it before closing."
                        )
                    }
                } else {
                    Section {
                        if store.server.isHosted {
                            TextField("Email", text: $email).textContentType(.emailAddress)
                                .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                        Picker("Access", selection: $role) {
                            Text("Viewer").tag("viewer")
                            Text("Editor").tag("editor")
                        }.pickerStyle(.segmented)
                        if store.server.isHosted { Toggle("Email Invitation", isOn: $send) }
                    } footer: {
                        Text(
                            role == "editor"
                                ? "Editors can view and edit all records and import statements."
                                : "Viewers see all accounts, balances, transactions and reports.")
                    }
                    Section {
                        Button(send ? "Send Invitation" : "Create Link") { Task { await invite() } }
                            .disabled(
                                (store.server.isHosted && !email.contains("@")) || !store.online || !store.isOwner
                                    || busy)
                        if let alert { Text(alert).foregroundStyle(.red) }
                    } footer: {
                        Text(
                            store.server.isHosted
                                ? "Only this email can join. This link replaces any previous invite to that address."
                                : "Open the link on your server to get a member key.")
                    }
                }
            }
            .navigationTitle("Invite Member").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(response.isNull ? "Cancel" : "Done") { dismiss() }.disabled(busy)
                }
            }.interactiveDismissDisabled(busy)
        }
    }
    private func invite() async {
        busy = true
        defer { busy = false }
        do {
            response = try await store.request(
                "/invitations", method: "POST",
                body: [
                    "email": .string(email.trimmingCharacters(in: .whitespacesAndNewlines)), "send": .bool(send),
                    "role": .string(role),
                ])
        } catch { alert = error.localizedDescription }
    }
}

func settingsDate(_ seconds: JSON) -> String {
    Date(timeIntervalSince1970: seconds.double).formatted(date: .abbreviated, time: .shortened)
}

private let reminderTopics = [
    ("bills", "Upcoming Payments"),
    ("tags", "Tag Reminders"),
    ("prices", "Price Targets"),
    ("invitations", "Invitation Activity"),
    ("household", "Household Changes"),
]

@MainActor
func deviceReminders(_ store: BudgetStore) -> [JSON] {
    let reminders = (try? store.evaluate("reminders", [store.data, .string(store.today)]))?.array ?? []
    return reminders.filter { preferenceValue(store, "reminder." + $0["topic"].string) != "hide" }
}

private struct ReminderPreferences: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @State private var preferences: JSON = .null
    @State private var message: String?
    @State private var busy = false

    private func onDevice(_ topic: String) -> Binding<Bool> {
        Binding {
            _ = revision
            return preferenceValue(store, "reminder." + topic) != "hide"
        } set: { enabled in
            UserDefaults.standard.set(enabled ? "" : "hide", forKey: preferenceKey(store, "reminder." + topic))
            revision &+= 1
        }
    }

    private func byMail(_ topic: String) -> Binding<Bool> {
        Binding {
            preferences["topics"].array.contains(.string(topic))
        } set: { enabled in
            var selected = preferences["topics"].array.filter { $0 != .string(topic) }
            if enabled { selected.append(.string(topic)) }
            let updated = selected
            Task { await update(updated) }
        }
    }

    var body: some View {
        Form {
            let events = preferences["events"].array.filter { onDevice($0["topic"].string).wrappedValue }
            let items = deviceReminders(store) + events
            if !items.isEmpty {
                Section {
                    ForEach(items) { item in Text(item["text"].string) }
                }
            }
            Section("In Budget") {
                ForEach(reminderTopics, id: \.0) { topic, label in
                    Toggle(label, isOn: onDevice(topic))
                }
            }
            Section {
                if let message {
                    Text(message).foregroundStyle(.secondary)
                    Button("Try Again") { Task { await update() } }.disabled(!store.online || busy)
                }
                if preferences["available"].bool {
                    ForEach(reminderTopics, id: \.0) { topic, label in
                        Toggle(label, isOn: byMail(topic)).disabled(busy || !store.online)
                    }
                } else if !preferences.isNull {
                    Text("This household can’t receive email reminders.").foregroundStyle(.secondary)
                } else if busy {
                    ProgressView()
                }
            } header: {
                Text("Email")
            } footer: {
                if preferences["available"].bool {
                    Text("Emails include reminder counts only, without financial details.")
                }
            }
        }
        .navigationTitle("Reminders")
        .task(id: store.online) { await update() }
    }

    private func update(_ topics: [JSON]? = nil) async {
        guard !busy else { return }
        guard store.online else {
            message = "Reconnect to manage email reminders."
            return
        }
        busy = true
        message = nil
        defer { busy = false }
        do {
            if let topics {
                preferences = try await store.request(
                    "/notifications", method: "POST", body: ["topics": .array(topics)])
            } else {
                preferences = try await store.request("/notifications")
            }
        } catch { message = error.localizedDescription }
    }
}

private struct HouseholdDataControls: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var removing = false
    @State private var typedName = ""
    @State private var confirmation: Bool?
    @State private var busy = false
    @State private var message: String?
    private var name: String { store.data["settings"]["name"].string }

    var body: some View {
        Form {
            Section {
                Picker("Action", selection: $removing) {
                    Text("Clear Financial Data").tag(false)
                    Text("Delete Household").tag(true)
                }.pickerStyle(.inline).onChange(of: removing) { typedName = "" }
            } footer: {
                Text(
                    removing
                        ? "Everyone loses access. All active records and files are deleted. Your subscription and other households stay unchanged."
                        : "Deletes everyone’s financial records, plans, bank links, imports, stored copies and history. Members and reusable categories stay."
                )
            }
            Section {
                LabeledContent("Accounts", value: "\(store.data["accounts"].array.count)")
                LabeledContent("Transactions", value: "\(store.data["transactions"].array.count)")
                LabeledContent("Scheduled Payments", value: "\(store.data["bills"].array.count)")
                TextField("Household Name", text: $typedName).autocorrectionDisabled()
                Button(removing ? "Delete Household" : "Clear Financial Data", role: .destructive) {
                    confirmation = removing
                }.disabled(
                    typedName.isEmpty || typedName != name || !store.online || !store.isOwner || busy
                        || !store.entries.isEmpty)
                if busy { ProgressView() }
                if !store.entries.isEmpty {
                    Text("Resolve unsynced entries before continuing.").foregroundStyle(.secondary)
                }
                if let message { Text(message).foregroundStyle(.secondary) }
            } header: {
                Text(name)
            } footer: {
                Text("This is permanent. Type “\(name)” to continue.")
            }
            if store.server.isHosted, !store.session["budgetOnly"].bool,
                let account = hostedAccountURL(store), let closure = URL(string: account.absoluteString + "#closure") {
                Section {
                    Link("Review Suite Account Closure", destination: closure)
                } footer: {
                    Text("Closing the suite account affects Budget, Finance and Invoicer.")
                }
            }
        }
        .navigationTitle("Household Data")
        .alert(
            removing ? "Permanently delete \(name)?" : "Clear financial data for \(name)?",
            isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
            presenting: confirmation
        ) { delete in
            Button(delete ? "Delete Permanently" : "Clear Data", role: .destructive) { Task { await apply(delete) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("This affects everyone and can’t be undone.")
        }
    }

    private func apply(_ delete: Bool) async {
        guard !busy, store.entries.isEmpty, store.online, store.isOwner, typedName == name, !name.isEmpty
        else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await store.request(
                delete ? "" : "/clear", method: delete ? "DELETE" : "POST",
                body: delete ? nil : ["revision": store.data["revision"], "name": .string(name)])
            typedName = ""
            await store.refresh()
            if delete {
                dismiss()
            } else {
                message =
                    result["cleanupPending"].bool
                    ? "Financial data cleared. File cleanup continues." : "Financial data cleared."
            }
        } catch { message = error.localizedDescription }
    }
}

struct WidgetSettings: View {
    @Environment(BudgetStore.self) private var store
    @State private var enabled = false
    @State private var metric: BudgetMetric = .available

    var body: some View {
        Form {
            Section {
                Toggle("Show amounts in widgets", isOn: Binding(
                    get: { enabled },
                    set: { value in
                        store.enableWidgets(value)
                        enabled = store.widgetsEnabled
                    }))
                    .disabled(!store.widgetsAvailable)
                    .accessibilityIdentifier("widgets.enable")
            } footer: {
                if store.widgetsAvailable {
                    Text("Only for this household on this device. Amounts are hidden when locked.")
                } else {
                    Text("Widget sharing is unavailable in this installation.")
                }
            }
            if enabled {
                Section {
                    Picker("Preview", selection: $metric) {
                        Text("Budget").tag(BudgetMetric.available)
                        Text("Spending").tag(BudgetMetric.spending)
                        Text("Cash").tag(BudgetMetric.balances)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("widgets.preview")
                    if let snapshot = store.widgetPreview {
                        BudgetPanel(metric: metric, family: .systemMedium, snapshot: snapshot, date: .now)
                            .frame(maxWidth: 346, minHeight: 132)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    } else {
                        Label("Refresh Budget to update widgets.", systemImage: "arrow.clockwise")
                    }
                } header: { Text("Preview") } footer: {
                    Text("Touch and hold the Home Screen, then choose Edit → Add Widget and search for Budget.")
                }
            }
        }
        .scrollContentBackground(.hidden).background(Color.budgetCanvas)
        .navigationTitle("Widgets").navigationBarTitleDisplayMode(.inline)
        .onAppear { enabled = store.widgetsEnabled }
    }
}
