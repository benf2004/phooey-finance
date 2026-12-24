import SwiftUI
#if !BUDGET_UI_TESTS
    import GoogleSignIn
#endif

@main
struct PhooeyBudgetApp: App {
    #if BUDGET_UI_TESTS
        @State private var store = AuthenticationFixture.makeStore()
    #else
        @State private var store = BudgetStore(widgets: WidgetPublisher.live())
    #endif
    @AppStorage("budgetAppearance") private var appearance = "system"
    var body: some Scene {
        WindowGroup {
            BudgetRoot().environment(store)
                .preferredColorScheme(appearance == "system" ? nil : appearance == "dark" ? .dark : .light)
        }
    }
}

private struct BudgetRoot: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.scenePhase) private var phase
    @State private var join = false
    @State private var widgetRoute: WidgetRoute?
    @State private var invitationText = ""

    @ViewBuilder private var accountActions: some View {
        if store.server.isHosted, let url = hostedAccountURL(store) {
            Link(store.session["budgetOnly"].bool ? "Manage Budget Sign-In" : "Manage Phooey Account", destination: url)
        }
        Button("Sign Out") { Task { await store.signOut() } }
    }

    var body: some View {
        @Bindable var store = store
        Group {
            if !store.restored {
                ProgressView()
            } else if !store.signedIn {
                Welcome(join: $join)
            } else if store.data.isNull {
                NavigationStack {
                    Group {
                        if store.busy {
                            ProgressView("Opening Budget…").foregroundStyle(Color.budgetMuted)
                        } else if !store.online {
                            ContentUnavailableView {
                                Label("Can’t Reach Budget", systemImage: "wifi.slash")
                            } description: {
                                Text("Connect to load this household on this device.")
                            } actions: {
                                Button("Try Again") { Task { await store.refresh() } }
                                    .buttonStyle(.borderedProminent).controlSize(.large)
                                if store.server.isHosted {
                                    Button("Use Invite Link") { join = true }.controlSize(.large)
                                }
                                accountActions
                            }
                        } else {
                            ContentUnavailableView {
                                Label("Open a Household", systemImage: "person.2")
                            } description: {
                                if store.session["ownUnavailable"].bool {
                                    Text("Check your subscription or accept an invitation.")
                                }
                            } actions: {
                                if store.server.isHosted {
                                    Button("Use Invite Link") { join = true }.buttonStyle(.borderedProminent)
                                }
                                Button("Refresh") { Task { await store.refresh() } }
                                accountActions
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.budgetCanvas)
                }
            } else {
                MainTabs(join: $join, widgetRoute: $widgetRoute).id(store.scope)
            }
        }
        .overlay {
            if phase != .active && store.authenticated {
                ZStack {
                    Color(uiColor: .systemBackground).ignoresSafeArea()
                    Image(systemName: "lock.fill").font(.largeTitle).foregroundStyle(Color("SupportingText"))
                }
            }
        }
        .task {
            await store.start()
            if !store.authenticated { widgetRoute = nil }
        }
        .onChange(of: store.authenticated) { if !store.authenticated { widgetRoute = nil } }
        .task(id: phase) {
            guard phase == .active else { return }
            store.checkExpiry()
            store.updateWidgets()
            while !Task.isCancelled {
                if store.authenticated { await store.refresh() }
                do { try await Task.sleep(for: .seconds(45)) } catch { break }
            }
        }
        .onOpenURL { url in
            #if !BUDGET_UI_TESTS
                if GIDSignIn.sharedInstance.handle(url) { return }
            #endif
            if let route = WidgetRoute(url: url) {
                store.checkExpiry()
                if store.authenticated || !store.restored { widgetRoute = route }
            } else if store.server.isHosted && (url.host == "invite" || url.host == "budget.phooey.foo") {
                store.receive(url.absoluteString)
            }
        }
        .sheet(isPresented: $join) {
            NavigationStack {
                Form {
                    Section {
                        TextField("Invitation link", text: $invitationText, axis: .vertical)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    } footer: {
                        Text("Sign in with the invited email.")
                    }
                }
                .navigationTitle("Join a Household").navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") {
                            invitationText = ""
                            join = false
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Continue") {
                            join = false
                            store.receive(invitationText)
                            invitationText = ""
                        }.disabled(invitationText.isEmpty)
                    }
                }
            }.presentationDetents([.medium, .large])
        }
        .alert(
            "Household Invitation",
            isPresented: Binding(
                get: { store.authenticated && store.invitation != nil && !store.busy && store.error == nil && !join },
                set: { _ in })
        ) {
            if let token = store.invitation {
                Button("Join Household") { Task { await store.respond(to: token, accept: true) } }
                Button("Decline", role: .destructive) { Task { await store.respond(to: token, accept: false) } }
            }
            Button("Later", role: .cancel) { store.invitation = nil }
        } message: {
            Text("All members can see the household’s financial history. Only join if you know the sender.")
        }
        .alert("Budget", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("OK") { store.error = nil }
        } message: {
            Text(store.error ?? "")
        }
    }
}

enum SectionTab: String, Hashable {
    case home, accounts, budget, insights
}
private enum AppSheet: String, Identifiable {
    case record, profile, queue, account, widgets
    var id: String { rawValue }
}

private struct MainTabs: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @Binding var join: Bool
    @Binding var widgetRoute: WidgetRoute?
    @State private var widgetVisits: [SectionTab: Int] = [:]
    @State private var tab = SectionTab.home
    @State private var sheet: AppSheet?
    @State private var leaving = false

    var body: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house.fill", value: SectionTab.home) {
                stack { HomeScreen(tab: $tab) }
            }
            Tab("Accounts", systemImage: "wallet.bifold.fill", value: SectionTab.accounts) {
                stack { AccountsScreen() }.id(widgetVisits[.accounts])
            }
            Tab("Budget", systemImage: "list.bullet.rectangle.fill", value: SectionTab.budget) {
                stack { BudgetScreen() }.id(widgetVisits[.budget])
            }
            Tab("Insights", systemImage: "chart.bar.fill", value: SectionTab.insights) {
                stack { InsightsScreen(monthToDate: widgetVisits[.insights] == nil ? nil : store.today) }
                    .id(widgetVisits[.insights])
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .onChange(of: widgetRoute, initial: true) {
            guard let route = widgetRoute else { return }
            widgetRoute = nil
            // A deep link must never replace an editor with unsaved changes.
            guard store.authenticated, !store.data.isNull, sheet == nil, !join,
                !UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                    .contains(where: { $0.keyWindow?.rootViewController?.presentedViewController != nil })
            else { return }
            switch route {
            case .settings: sheet = .widgets; return
            case .balances: tab = .accounts
            case .available: tab = .budget
            case .spending: tab = .insights
            }
            store.day = store.today
            widgetVisits[tab, default: 0] += 1
        }
        .environment(\.budgetPreferenceRevision, revision)
        .environment(\.defaultMinListRowHeight, preferenceValue(store, "density") == "compact" ? 44 : 50)
        .sheet(item: $sheet) { item in
            switch item {
            case .account: AccountEditor()
            case .record: TransactionEditor()
            case .profile: modal { HouseholdSettings() }
            case .widgets: modal { WidgetSettings() }
            case .queue: modal { PendingPurchases() }
            }
        }
        .confirmationDialog(
            "Sign out and clear local data?", isPresented: $leaving, titleVisibility: .visible
        ) {
            Button("Sign Out", role: .destructive) { Task { await store.signOut() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            if leaving, store.queuedCount > 0 {
                Text("Unsynced entries in all your households will be lost.")
            }
        }
    }
    private func modal<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { sheet = nil } } }
        }
    }
    private var addAction: some View {
        let account = store.data["accounts"].array.isEmpty
        return Button {
            sheet = account ? .account : .record
        } label: {
            Label(account ? "Add Account" : "Add Transaction", systemImage: "plus")
                .labelStyle(.iconOnly).font(.title3.weight(.semibold))
        }.tint(Color.budgetAction).keyboardShortcut("n").disabled(store.busy || (account && !store.online))
    }

    private func stack<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Section(store.data["settings"]["name"].string) {
                            Button("Household Settings", systemImage: "gearshape") { sheet = .profile }
                            Button("Sync Queue", systemImage: "arrow.triangle.2.circlepath") { sheet = .queue }
                            if store.server.isHosted {
                                Button("Join a Household", systemImage: "person.badge.plus") { join = true }
                            }
                        }
                        if store.session["households"].array.count > 1 {
                            Section("Switch Household") {
                                ForEach(store.session["households"].array) { home in
                                    Button(
                                        home["name"].string,
                                        systemImage: store.household.id == home.id ? "checkmark" : "house"
                                    ) {
                                        Task { await store.refresh(home.id) }
                                    }.disabled(!store.online || store.busy)
                                }
                            }
                        }
                        if !store.server.isHosted {
                            Label(store.server.base, systemImage: "server.rack")
                        }
                        Button(
                            "Sign Out",
                            systemImage: "rectangle.portrait.and.arrow.right", role: .destructive
                        ) { leaving = true }
                        .disabled(store.busy)
                    } label: {
                        Label(
                            "Household", systemImage: "person.crop.circle")
                    }
                }
                if store.canEdit {
                    if #available(iOS 26, *) {
                        ToolbarItem(placement: .primaryAction) {
                            addAction.buttonStyle(.glassProminent).buttonBorderShape(.circle)
                        }
                    } else {
                        ToolbarItem(placement: .primaryAction) {
                            addAction.buttonStyle(.borderedProminent).buttonBorderShape(.circle)
                        }
                    }
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if !store.online || !store.entries.isEmpty {
                Button {
                    sheet = .queue
                } label: {
                    HStack {
                        Label(
                            store.online ? "Sync queue" : "Offline",
                            systemImage: store.online ? "arrow.triangle.2.circlepath" : "wifi.slash")
                        Spacer()
                        if !store.entries.isEmpty {
                            Text("\(store.entries.count) waiting")
                        } else {
                            Text(store.updated, style: .relative)
                        }
                        Image(systemName: "chevron.right")
                    }.padding(.horizontal).frame(minHeight: 44).font(.subheadline.weight(.medium)).background(.bar)
                }
            }
        }
    }
}
extension EnvironmentValues { @Entry var budgetPreferenceRevision: Int = 0 }

private struct PendingPurchases: View {
    @Environment(BudgetStore.self) var store
    @State var remove: QueuedEntry?
    var body: some View {
        List {
            Section {
                LabeledContent("Last sync", value: store.updated.formatted(date: .abbreviated, time: .shortened))
                Button("Sync Now", systemImage: "arrow.triangle.2.circlepath") { Task { await store.refresh() } }
                    .disabled(store.busy)
            } footer: {
                Text("Pending entries count toward totals after sync.")
            }
            if store.entries.isEmpty { ContentUnavailableView("Nothing Waiting", systemImage: "checkmark.circle") }
            ForEach(store.entries) { item in
                Section {
                    TransactionRow(entry: item.entry)
                    if let reason = item.warning {
                        Text(reason).foregroundStyle(Color("SupportingText"))
                        if let match = store.data["transactions"].array.first(where: { $0.id == item.possibleMatch }) {
                            NavigationLink {
                                TransactionDetail(entry: match)
                            } label: {
                                TransactionRow(entry: match)
                            }
                        }
                        if store.canEdit {
                            Button(item.possibleMatch == nil ? "Try Again" : "Keep Both") {
                                Task { await store.resolve(item, keep: true) }
                            }
                            .disabled(!store.online || store.busy)
                        }
                    }
                    if item.submitted == nil {
                        Button(
                            item.possibleMatch == nil ? "Discard Entry" : "Use Existing Purchase", role: .destructive
                        ) { remove = item }.disabled(store.busy)
                    }
                } header: {
                    Text(item.warning == nil ? "Waiting to sync" : "Review")
                }
            }
        }
        .navigationTitle("Sync Queue")
        .confirmationDialog(
            "Remove this local entry? Your posted records won’t change.",
            isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), titleVisibility: .visible,
            presenting: remove
        ) { item in
            Button("Remove Local Entry", role: .destructive) { Task { await store.resolve(item, keep: false) } }
        }
    }
}
