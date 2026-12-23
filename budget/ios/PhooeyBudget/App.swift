import SwiftUI

@main
struct PhooeyBudgetApp: App {
    @State private var store = BudgetStore()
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
    @State private var invitationText = ""

    var body: some View {
        @Bindable var store = store
        Group {
            if !store.restored {
                ProgressView()
            } else if !store.signedIn {
                Welcome(join: $join)
            } else if store.data.isNull {
                NavigationStack {
                    if store.busy {
                        ProgressView("Opening Budget…")
                    } else {
                        ContentUnavailableView {
                            Label("Open a Household", systemImage: "person.2")
                        } description: {
                            Text(
                                store.session["ownUnavailable"].bool
                                    ? "Check your Budget subscription or accept a household invitation."
                                    : "Sign in with an active household or paste an invitation link.")
                        } actions: {
                            Button("Enter Invitation") { join = true }.buttonStyle(.borderedProminent)
                            Button("Refresh") { Task { await store.refresh() } }
                            if let url = hostedAccountURL(store),
                                url.scheme == "https"
                            {
                                Link(store.session["budgetOnly"].bool ? "Manage Budget Sign-In" : "Manage Phooey Account", destination: url)
                            }
                            Button("Sign Out") { Task { await store.signOut() } }
                        }
                    }
                }
            } else {
                MainTabs(join: $join).id(store.scope)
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
        .task { await store.start() }
        .task(id: phase) {
            guard phase == .active else { return }
            while !Task.isCancelled {
                if store.authenticated { await store.refresh() }
                do { try await Task.sleep(for: .seconds(45)) } catch { break }
            }
        }
        .onOpenURL { url in
            if url.host == "invite" || url.host == "budget.phooey.foo" { store.receive(url.absoluteString) }
        }
        .sheet(isPresented: $join) {
            NavigationStack {
                Form {
                    Section {
                        TextField("Invitation link", text: $invitationText, axis: .vertical)
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    } footer: {
                        Text("Paste the private link from the household owner. Sign in with the email they invited.")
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
            Text("Everyone in this household can see its financial history. Only join if you recognize the invitation.")
        }
        .alert("Budget", isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })) {
            Button("OK") { store.error = nil }
        } message: {
            Text(store.error ?? "")
        }
    }
}

private struct Welcome: View {
    @Environment(BudgetStore.self) private var store
    @Binding var join: Bool
    var body: some View {
        GeometryReader { geo in
            ScrollView {
                VStack(spacing: 24) {
                    Spacer(minLength: 16)
                    VStack(spacing: 2) {
                        Image("PhooeyMark").resizable().scaledToFit().frame(maxWidth: 184).accessibilityHidden(true)
                        Text("budget").font(.system(.largeTitle, design: .rounded, weight: .bold)).foregroundStyle(
                            .tint)
                    }.accessibilityElement(children: .ignore).accessibilityLabel("phooey! budget")
                    Spacer(minLength: 8)
                    BudgetIllustration().frame(maxWidth: 330)
                    Spacer(minLength: 12)
                    VStack(spacing: 10) {
                        Button {
                            Task { await store.signIn() }
                        } label: {
                            HStack {
                                if store.busy { ProgressView() }
                                Text(store.invitation == nil ? "Sign In with Phooey" : "Sign In to Join").fontWeight(
                                    .semibold)
                            }.frame(maxWidth: .infinity)
                        }.buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
                        Button {
                            store.sample()
                        } label: {
                            Text("Try a Sample Budget").fontWeight(.semibold).frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered).controlSize(.large).buttonBorderShape(.capsule)
                        Button("Use an Invitation Link") { join = true }.frame(minHeight: 44)
                    }.disabled(store.busy)
                    Spacer(minLength: 6)
                }
                .frame(maxWidth: 390).padding(.horizontal, 26)
                .frame(maxWidth: .infinity, minHeight: geo.size.height)
            }
        }
    }
}

// A small, illustrative stack of spending limits. Real figures first appear
// after choosing either the hosted ledger or the resettable sample.
private struct BudgetIllustration: View {
    @Environment(\.accessibilityReduceMotion) var reduceMotion
    @State private var revealed = false
    var body: some View {
        VStack(spacing: 16) {
            ForEach(0..<3, id: \.self) { i in
                let tint: [Color] = [.teal, .orange, .accentColor]
                HStack(spacing: 14) {
                    Image(systemName: ["basket.fill", "cup.and.saucer.fill", "tram.fill"][i])
                        .font(.title3).frame(width: 42, height: 42)
                        .background(tint[i].opacity(0.13), in: Circle())
                    GeometryReader { box in
                        Capsule().fill(tint[i].opacity(0.13)).overlay(alignment: .leading) {
                            Capsule().fill(tint[i]).frame(
                                width: box.size.width * (revealed || reduceMotion ? [0.62, 0.39, 0.83][i] : 0))
                        }
                    }.frame(height: 12)
                }.foregroundStyle(tint[i])
            }
        }.padding(22).background(
            Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 27)
        )
        .overlay(RoundedRectangle(cornerRadius: 27).stroke(.quaternary))
        .shadow(color: .indigo.opacity(0.09), radius: 20, y: 9)
        .onAppear { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.58)) { revealed = true } }
        .accessibilityHidden(true)
    }
}

enum SectionTab: String, Hashable {
    case home, accounts, budget, insights
    static var initial: Self {
        #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-sample"),
                let tab = UserDefaults.standard.string(forKey: "sampleTab")
            {
                return Self(rawValue: tab) ?? .home
            }
        #endif
        return .home
    }
}
private enum AppSheet: String, Identifiable {
    case record, profile, queue, account
    static var initial: Self? {
        #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-sample"),
                let destination = UserDefaults.standard.string(forKey: "sampleSheet")
            {
                return Self(rawValue: destination)
            }
        #endif
        return nil
    }
    var id: String { rawValue }
}

private struct MainTabs: View {
    @Environment(BudgetStore.self) private var store
    @AppStorage("budgetPreferenceRevision") private var revision = 0
    @Binding var join: Bool
    @State private var tab = SectionTab.initial
    @State private var sheet = AppSheet.initial
    @State private var leaving = false

    var body: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house.fill", value: SectionTab.home) {
                stack { HomeScreen(tab: $tab) }
            }
            Tab("Accounts", systemImage: "wallet.bifold.fill", value: SectionTab.accounts) {
                stack { AccountsScreen() }
            }
            Tab("Budget", systemImage: "list.bullet.rectangle.fill", value: SectionTab.budget) {
                stack { BudgetScreen() }
            }
            Tab("Insights", systemImage: "chart.bar.fill", value: SectionTab.insights) { stack { InsightsScreen() } }
        }
        .tabViewStyle(.sidebarAdaptable)
        .environment(\.budgetPreferenceRevision, revision)
        .environment(\.defaultMinListRowHeight, preferenceValue(store, "density") == "compact" ? 44 : 50)
        .sheet(item: $sheet) { item in
            switch item {
            case .account: AccountEditor()
            case .record: TransactionEditor()
            case .profile: modal { HouseholdSettings() }
            case .queue: modal { PendingPurchases() }
            }
        }
        .confirmationDialog(
            store.isDemo
                ? "Leave the sample? Your sample edits will reset."
                : "Sign out and remove the saved data on this device?", isPresented: $leaving, titleVisibility: .visible
        ) {
            Button(store.isDemo ? "Leave Sample" : "Sign Out", role: .destructive) { Task { await store.signOut() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            if leaving, store.queuedCount > 0 {
                Text("Signing out removes all unsynced entries for your account across households. Review them first.")
            }
        }
    }
    private func modal<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { sheet = nil } } }
        }
    }
    private func stack<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        NavigationStack {
            content().toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Section(store.data["settings"]["name"].string) {
                            Button("Household Settings", systemImage: "gearshape") { sheet = .profile }
                            Button("Sync Queue", systemImage: "arrow.triangle.2.circlepath") { sheet = .queue }
                            if !store.isDemo {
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
                        Button(
                            store.isDemo ? "Leave Sample" : "Sign Out",
                            systemImage: "rectangle.portrait.and.arrow.right", role: .destructive
                        ) { leaving = true }
                        .disabled(store.busy)
                    } label: {
                        Label(
                            "Household", systemImage: store.isDemo ? "person.crop.circle.dashed" : "person.crop.circle")
                    }
                }
                if store.canEdit {
                    ToolbarItem(placement: .primaryAction) {
                        Button {
                            sheet = store.data["accounts"].array.isEmpty ? .account : .record
                        } label: {
                            Label(
                                store.data["accounts"].array.isEmpty ? "Add Account" : "Add Transaction",
                                systemImage: "plus")
                        }
                        .keyboardShortcut("n").disabled(store.busy)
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
                    .disabled(store.busy || store.isDemo)
            } footer: {
                Text("New entries are kept on this device and count toward totals once confirmed.")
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
