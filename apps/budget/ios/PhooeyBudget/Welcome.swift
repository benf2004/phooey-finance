import AuthenticationServices
import SwiftUI

extension HostedSignIn.Step {
    fileprivate var heading: String {
        switch self {
        case .signIn: "Welcome back"
        case .signUp: "Create an account"
        case .verifySignup, .verifyReset, .verifyEmail: "Check your email"
        case .create: "Your details"
        case .recover: "Forgot password?"
        case .reset: "Reset password"
        case .authenticator: "Authenticator code"
        }
    }
    fileprivate var action: String {
        switch self {
        case .signIn: "Sign In"
        case .recover, .signUp: "Send Code"
        case .verifyReset, .verifySignup, .verifyEmail, .authenticator: "Verify Code"
        case .create: "Create Account"
        case .reset: "Reset Password"
        }
    }
}

struct Welcome: View {
    @Binding var join: Bool
    @Environment(\.authorizationController) private var controller
    private var keyOnly: Bool { stage == .authenticator && auth?.allowsCode == false }
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(BudgetStore.self) private var store
    @State private var activeProvider: BudgetProvider?
    @State private var preparedGoogle: HostedSignIn?
    @State private var providerIssue: ProviderIssue?
    private struct ProviderIssue: Identifiable {
        let id: BudgetProvider
        let message: String
    }
    @State private var stage = HostedSignIn.Step.signIn
    @State private var email = ""
    @State private var password = ""
    @State private var name = ""
    @State private var code = ""
    @State private var auth: HostedSignIn?
    @State private var serverSheet = false
    @State private var request: Task<Void, Never>?
    @State private var issue: String?
    @State private var notice: String?
    @FocusState private var field: Field?
    private enum Field { case email, password, code, name }
    private var busy: Bool { request != nil || store.busy }

    var body: some View {
        GeometryReader { geometry in
            welcome(compact: geometry.size.width < 390 || geometry.size.height < 730)
        }
        .background(Color.budgetCanvas)
        .alert(item: $providerIssue) { issue in
            Alert(title: Text(issue.id.failureTitle), message: Text(issue.message), dismissButton: .default(Text("OK")))
        }
        .sheet(isPresented: $serverSheet) { ServerSignIn() }
        .onAppear {
            guard store.server.isHosted, preparedGoogle == nil, !busy else { return }
            let client = HostedSignIn(http: store.http)
            client.prepareGoogle()
            preparedGoogle = client
        }
        .onDisappear {
            preparedGoogle?.discardGoogle()
            preparedGoogle = nil
            if !store.authenticated { cancel() }
        }
    }

    private func welcome(compact: Bool) -> some View {
        ScrollView {
            VStack(spacing: compact ? 10 : 20) {
                header
                if stage == .signIn {
                    VStack(spacing: compact ? 8 : 10) {
                        ForEach(BudgetProvider.allCases, id: \.self) { method in
                            providerButton(method, compact: compact)
                        }
                    }
                    HStack(spacing: 12) {
                        line
                        Text("or").font(.subheadline).foregroundStyle(Color.budgetMuted).fixedSize()
                        line
                    }.accessibilityHidden(true)
                }
                VStack(spacing: compact ? 8 : 12) {
                    if !keyOnly { fields }
                    if let issue { authMessage(issue, error: true) }
                    if let notice { authMessage(notice) }
                    if stage == .create || stage == .reset {
                        Text("8+ characters, upper and lowercase, a number and a symbol.")
                            .font(.subheadline).foregroundStyle(Color.budgetMuted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if stage == .create {
                        Text(
                            "By creating an account, you confirm you’re at least 18 and agree to the [Terms](https://legal.phooey.foo/terms/). Read our [Privacy Policy](https://legal.phooey.foo/privacy/)."
                        )
                        .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if busy && activeProvider == nil {
                        HStack {
                            ProgressView()
                            Button("Cancel") { cancel() }.frame(minHeight: 44)
                        }
                    } else {
                        if !keyOnly {
                            authPrimary(
                                stage == .signIn && store.invitation != nil ? "Sign In to Join" : stage.action,
                                id: "signInSubmit"
                            ) { submit(stage) }
                        }
                        if stage == .authenticator, let auth, auth.allowsKey {
                            Button("Use a security key") {
                                run { try await apply(auth.verifyKey(authorize: authorize)) }
                            }.frame(minHeight: 44)
                        }
                        secondaryActions
                    }
                }
                .disabled(activeProvider != nil)
                if stage == .signIn {
                    Button {
                        field = nil
                        password = ""
                        serverSheet = true
                    } label: {
                        Text("Connect to your server").font(.subheadline).foregroundStyle(Color.budgetMuted)
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .disabled(busy)
                    .accessibilityIdentifier("connectServer")
                }
            }
            .frame(maxWidth: 440).padding(.horizontal, 24).padding(.vertical, compact ? 8 : 24)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        .clipped()
        // Reflow from the top when a centered form first becomes scrollable.
        .id(textSize)
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(alignment: .center, spacing: 6) {
                Image("PhooeyMark").resizable().scaledToFit().frame(width: 100)
                Text("budget").font(.system(.title2, design: .rounded, weight: .bold)).foregroundStyle(.tint)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityElement(children: .ignore).accessibilityLabel("phooey! budget")
            Text(keyOnly ? "Verify with a security key" : stage.heading).font(.largeTitle.bold()).foregroundStyle(Color.budgetInk)
                .accessibilityAddTraits(.isHeader)
            if stage != .authenticator && (stage.needsCode || stage == .create || stage == .reset) {
                Text(email)
            } else if stage == .signIn, store.invitation != nil {
                Text("Use the invited email address.")
            }
        }
        .foregroundStyle(Color.budgetMuted).multilineTextAlignment(.center)
    }

    private var fields: some View {
        VStack(alignment: .leading, spacing: 0) {
            if stage.needsEmail {
                AuthField("Email", icon: "envelope") {
                    let prompt = Text(verbatim: textSize.isAccessibilitySize ? "Required" : "Email")
                        .foregroundColor(.budgetMuted)
                    TextField("Email", text: $email, prompt: prompt)
                        .textContentType(.username).keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().focused($field, equals: .email)
                        .submitLabel(stage == .signIn ? .next : .send)
                        .onSubmit { if stage == .signIn { field = .password } else { submit(stage) } }
                        .accessibilityIdentifier("signInEmail")
                        .accessibilityHint("Use your Phooey account email.")
                }
            }
            if stage.needsCode {
                AuthField("Verification Code", icon: "number") {
                    let prompt = Text(verbatim: textSize.isAccessibilitySize ? "6 digits" : "6-digit code")
                        .foregroundColor(.budgetMuted)
                    TextField("Six-digit code", text: $code, prompt: prompt)
                        .keyboardType(.numberPad).textContentType(.oneTimeCode).monospacedDigit()
                        .focused($field, equals: .code).onSubmit { submit(stage) }
                        .accessibilityIdentifier("verificationCode")
                }
            }
            if stage == .create {
                AuthField("Name", icon: "person") {
                    let prompt = Text(verbatim: textSize.isAccessibilitySize ? "Required" : "Name")
                        .foregroundColor(.budgetMuted)
                    TextField("Name", text: $name, prompt: prompt)
                        .textContentType(.name)
                        .focused($field, equals: .name).submitLabel(.next).onSubmit { field = .password }
                }
            }
            if stage.needsPassword {
                if stage != .reset { Divider() }
                AuthField(stage == .signIn ? "Password" : "New Password", icon: "lock") {
                    SecretInput(
                        value: $password, title: stage == .signIn ? "Password" : "New password",
                        id: "signInPassword", type: stage == .signIn ? .password : .newPassword
                    )
                    .focused($field, equals: .password).onSubmit { submit(stage) }
                }
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 4)
        .background(Color.budgetCard, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .disabled(busy)
    }

    @ViewBuilder private var secondaryActions: some View {
        if stage == .signIn {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 18) { links }.fixedSize(horizontal: true, vertical: false)
                VStack(spacing: 0) { links }
            }.font(.subheadline.weight(.medium))
        } else {
            if stage.needsCode && stage != .authenticator {
                Button("Resend Code") {
                    if stage == .verifyEmail {
                        run {
                            try await auth?.resendEmail()
                            code = ""
                            notice = "New code sent."
                        }
                    } else {
                        submit(stage == .verifyReset ? .recover : .signUp)
                    }
                }.frame(minHeight: 44)
            }
            if stage == .signUp {
                Button {
                    field = nil
                    reset(to: .signIn)
                    join = true
                } label: {
                    Text("Use an invitation link").frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityIdentifier("joinInvitation")
            }
            Button("Back to Sign In") { reset(to: .signIn) }.frame(minHeight: 44)
        }
    }

    @ViewBuilder private var links: some View {
        Button {
            reset(to: .recover)
        } label: {
            Text("Forgot Password?").frame(minHeight: 44).contentShape(Rectangle())
        }
        Button {
            reset(to: .signUp)
        } label: {
            Text("Sign up").bold().frame(minHeight: 44).contentShape(Rectangle())
        }
    }

    private func reset(to step: HostedSignIn.Step) {
        field = nil
        password = ""
        code = ""
        name = ""
        issue = nil
        notice = nil
        auth = nil
        stage = step
    }

    private func cancel() {
        request?.cancel()
        request = nil
        activeProvider = nil
        reset(to: .signIn)
    }

    private func authorize(_ method: BudgetProvider, _ options: JSON, _ second: Bool) async throws -> JSON {
        #if BUDGET_UI_TESTS
            if ProcessInfo.processInfo.arguments.contains("-holdProvider") {
                try await Task.sleep(for: .seconds(30))
            }
            throw CancellationError()
        #else
            return try await NativeAuthorization.authorize(method, options, second, controller: controller)
        #endif
    }

    private func provider(_ method: BudgetProvider) {
        guard !busy else { return }
        let client: HostedSignIn
        if method == .google, let preparedGoogle {
            client = preparedGoogle
            self.preparedGoogle = nil
        } else {
            client = HostedSignIn(http: store.http)
        }
        auth = client
        run(provider: method) { try await apply(client.provider(method, authorize: authorize)) }
    }

    private func submit(_ step: HostedSignIn.Step) {
        guard !busy else { return }
        let client = auth ?? HostedSignIn(http: store.http)
        auth = client
        run {
            try await apply(client.submit(step, address: email, password: password, code: code, name: name))
        }
    }

    private func apply(_ response: HostedSignIn.Result) async throws {
        try Task.checkCancellation()
        password = ""
        code = ""
        switch response {
        case .next(let next):
            if stage == next { notice = "New code sent." }
            stage = next
        case .session(let value): try await store.signIn(value)
        case .returnToLogin(let text):
            reset(to: .signIn)
            notice = text
        }
    }

    private func run(provider: BudgetProvider? = nil, _ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        field = nil
        issue = nil
        notice = nil
        activeProvider = provider
        request = Task {
            defer {
                if !Task.isCancelled {
                    activeProvider = nil
                    request = nil
                }
            }
            do { try await operation() }
            catch is CancellationError {}
            catch let error as ASAuthorizationError where error.code == .canceled {}
            catch {
                guard !Task.isCancelled else { return }
                if let provider {
                    providerIssue = ProviderIssue(id: provider, message: provider.failureMessage(error))
                } else if stage == .authenticator, error is ASAuthorizationError {
                    issue = "Couldn’t verify the security key. Try again."
                } else {
                    issue = error.localizedDescription
                }
            }
        }
    }
}

private struct ServerSignIn: View {
    @Environment(BudgetStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var address = ""
    @State private var key = ""
    @State private var checked: BudgetServer?
    @State private var request: Task<Void, Never>?
    @State private var issue: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !textSize.isAccessibilitySize {
                        Image(systemName: "server.rack").font(.largeTitle).foregroundStyle(.tint).accessibilityHidden(
                            true)
                    }
                    Text("Connect to server").font(.largeTitle.bold()).foregroundStyle(Color.budgetInk)
                        .accessibilityAddTraits(.isHeader)
                    if let server = checked {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("Self-hosted Budget", systemImage: "lock.fill").font(.subheadline)
                            Text(server.base).font(.headline).foregroundStyle(Color.budgetInk)
                                .textSelection(.enabled).accessibilityIdentifier("checkedServer")
                        }
                        AuthField("Access Key", icon: "key", showsLabel: true) {
                            SecretInput(value: $key, title: "Owner or member key", id: "serverKey", type: .password)
                                .onSubmit { connect() }
                        }.budgetSurface().disabled(request != nil)
                        Text("Use a key issued by this server only.")
                    } else {
                        Text("Use HTTPS. Include /budget for the Phooey suite.")
                        AuthField("Server Address", icon: "globe", showsLabel: true) {
                            let prompt = Text(
                                verbatim: textSize.isAccessibilitySize ? "https://" : "https://budget.example.com"
                            )
                            .foregroundColor(.budgetMuted)
                            TextField("Server Address", text: $address, prompt: prompt).keyboardType(.URL)
                                .textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                                .submitLabel(.go).onSubmit { connect() }.accessibilityIdentifier("serverAddress")
                        }.budgetSurface().disabled(request != nil)
                    }
                    if let issue { authMessage(issue, error: true) }
                    if request != nil {
                        ProgressView(checked == nil ? "Checking server…" : "Signing in…")
                            .frame(maxWidth: .infinity)
                    } else {
                        authPrimary(
                            checked == nil ? "Check Server" : "Sign In",
                            id: checked == nil ? "checkServer" : "submitServer", perform: connect)
                        if checked != nil {
                            Button("Change Server") {
                                checked = nil
                                key = ""
                                issue = nil
                            }.frame(maxWidth: .infinity, minHeight: 44)
                        }
                    }
                }
                .foregroundStyle(Color.budgetMuted)
                .frame(maxWidth: 440).padding(24).frame(maxWidth: .infinity)
            }
            .background(Color.budgetCanvas)
            .scrollDismissesKeyboard(.interactively)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        cancel()
                        dismiss()
                    }
                }
            }
        }
        .onDisappear { if !store.authenticated { cancel() } }
    }

    private func cancel() {
        request?.cancel()
        key = ""
    }

    private func connect() {
        guard request == nil else { return }
        issue = nil
        request = Task {
            defer { request = nil }
            do {
                if let server = checked {
                    let value = try await store.http.connect(server, key: key)
                    key = ""
                    try await store.signIn(value)
                } else {
                    checked = try await store.http.discover(address)
                }
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }
}

private struct SecretInput: View {
    @Binding var value: String
    let title: String
    let id: String
    let type: UITextContentType
    @State private var visible = false
    @Environment(\.scenePhase) private var phase
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 4) {
            Group {
                let placeholder = Text(verbatim: textSize.isAccessibilitySize ? "Required" : title).foregroundColor(
                    .budgetMuted)
                if visible {
                    TextField(title, text: $value, prompt: placeholder)
                } else {
                    SecureField(title, text: $value, prompt: placeholder)
                }
            }
            .textContentType(type).textInputAutocapitalization(.never).autocorrectionDisabled()
            .submitLabel(.go).privacySensitive().accessibilityIdentifier(id)
            Button {
                visible.toggle()
            } label: {
                Image(systemName: visible ? "eye.slash" : "eye")
                    .imageScale(textSize.isAccessibilitySize ? .small : .medium)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).foregroundStyle(Color.budgetMuted)
            .accessibilityLabel(visible ? "Hide \(title)" : "Show \(title)")
        }
        .onChange(of: phase) { if phase != .active { visible = false } }
        .onChange(of: enabled) { if !enabled { visible = false } }
    }
}

private func authPrimary(_ title: String, id: String, perform: @escaping () -> Void) -> some View {
    Button(action: perform) {
        Text(title).font(.headline).foregroundStyle(Color(uiColor: .systemBackground))
            .frame(maxWidth: .infinity, minHeight: 24)
    }
    .buttonStyle(.borderedProminent).controlSize(.large).buttonBorderShape(.capsule)
    .accessibilityIdentifier(id)
}

extension Welcome {
    private var line: some View {
        Rectangle().fill(Color.secondary.opacity(0.25)).frame(height: 1)
    }

    private func providerButton(_ method: BudgetProvider, compact: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: textSize.isAccessibilitySize ? 24 : 32, style: .continuous)
        let working = activeProvider == method
        return Button {
            if working { cancel() } else { provider(method) }
        } label: {
            HStack(spacing: 9) {
                Group {
                    switch method {
                    case .apple: Image(systemName: "apple.logo")
                    case .google: Image("GoogleMark").resizable().scaledToFit().frame(width: 20, height: 20)
                    case .passkey: Image(systemName: "person.badge.key.fill")
                    }
                }
                .font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .frame(minWidth: 24).accessibilityHidden(true)
                Text(method.title).font(.headline).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // Measure the normal label even while waiting so the form stays in place.
            .opacity(working ? 0 : 1)
            .overlay {
                if working {
                    HStack(spacing: 10) {
                        ProgressView().tint(method == .apple ? Color(uiColor: .systemBackground) : .primary)
                        Text("Cancel").font(.headline)
                    }
                }
            }
            .padding(.horizontal, 16).padding(.vertical, textSize.isAccessibilitySize ? 12 : 6)
            .frame(maxWidth: .infinity, minHeight: compact ? 46 : 52)
            .foregroundStyle(method == .apple ? Color(uiColor: .systemBackground) : Color.budgetInk)
            .background(method == .apple ? Color.primary : Color.budgetCard, in: shape)
            .overlay { shape.strokeBorder(Color.secondary.opacity(0.28), lineWidth: method == .apple ? 0 : 1) }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(busy && (!working || store.busy))
        .accessibilityLabel(working ? "Cancel sign-in" : method.title)
        .accessibilityIdentifier("signIn." + method.rawValue)
    }
}

private struct AuthField<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    let label: String
    let icon: String
    let showsLabel: Bool
    let content: Content

    init(_ label: String, icon: String, showsLabel: Bool = false, @ViewBuilder content: () -> Content) {
        self.label = label
        self.icon = icon
        self.showsLabel = showsLabel
        self.content = content()
    }

    var body: some View {
        HStack(spacing: 12) {
            if !textSize.isAccessibilitySize {
                Image(systemName: icon).foregroundStyle(Color.budgetMuted).frame(width: 24).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 0) {
                if showsLabel || textSize.isAccessibilitySize {
                    Text(label).font(.subheadline.weight(.medium)).foregroundStyle(Color.budgetMuted)
                        .accessibilityHidden(true)
                }
                content.frame(minHeight: 44).foregroundStyle(Color.budgetInk)
            }
        }.padding(.vertical, 6)
    }
}

private func authMessage(_ text: String, error: Bool = false) -> some View {
    Label(text, systemImage: error ? "exclamationmark.circle" : "info.circle")
        .font(.subheadline).foregroundStyle(error ? Color.budgetNegative : Color.budgetMuted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .onAppear { AccessibilityNotification.Announcement(text).post() }
}
