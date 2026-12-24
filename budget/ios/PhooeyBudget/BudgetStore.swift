import Foundation
import Network
import Observation

@MainActor @Observable final class BudgetStore {
    private(set) var data: JSON = .null
    private(set) var result: JSON = .null
    private(set) var session: JSON = .null
    private(set) var household: JSON = .null
    private(set) var today = isoDay(.now)
    private(set) var online = true {
        didSet { if online != oldValue && !data.isNull { updateWidgets() } }
    }
    private(set) var busy = false
    private(set) var entries: [QueuedEntry] = []
    private(set) var updated = Date.distantPast {
        didSet { if !data.isNull { updateWidgets() } }
    }
    @ObservationIgnored private let widgets: WidgetPublisher?
    var widgetsAvailable: Bool { widgets != nil }
    var widgetPreview: WidgetSnapshot? {
        guard authenticated, widgetsEnabled, !data.isNull else { return nil }
        return widgets?.last
    }
    var widgetsEnabled: Bool { widgets?.enabled(scope) == true }
    func enableWidgets(_ enabled: Bool) {
        guard authenticated, !data.isNull else { return }
        widgets?.set(enabled, for: scope)
        if enabled { updateWidgets() }
    }
    func updateWidgets() {
        guard let widgets, let credential else { return }
        widgets.publish(self, expires: credential.expires)
    }
    private(set) var authenticated = false
    private(set) var restored = false
    var error: String?
    var invitation: String?
    var day = isoDay(.now) {
        didSet {
            guard oldValue != day, !data.isNull else { return }
            do { result = try summary(data) } catch { self.error = error.localizedDescription }
        }
    }
    @ObservationIgnored private let engine = LedgerEngine()
    @ObservationIgnored private var credential: Credential?
    private(set) var server: BudgetServer = .hosted
    @ObservationIgnored private let storage: LocalLedger
    private var local: LocalLedger { storage.scoped(to: server) }
    @ObservationIgnored private let vault: any CredentialStorage
    typealias Sender = @MainActor (String, String, String, Data?) async throws -> JSON
    @ObservationIgnored private let fixture: Sender?
    @ObservationIgnored let http: BudgetHTTP
    @ObservationIgnored private let monitor: NWPathMonitor?

    init(
        local: LocalLedger = LocalLedger(), vault: any CredentialStorage = SessionVault(),
        monitor: NWPathMonitor? = NWPathMonitor(),
        http: BudgetHTTP = .live, widgets: WidgetPublisher? = nil, perform: Sender? = nil
    ) {
        self.widgets = widgets
        self.storage = local
        self.vault = vault
        self.monitor = monitor
        self.fixture = perform
        self.http = http
    }
    deinit {
        monitor?.cancel()
        expiry?.cancel()
    }
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored private var indexes: [String: [String: JSON]] = [:]
    var currency: String { data["settings"]["currency"].string.isEmpty ? "USD" : data["settings"]["currency"].string }
    var isOwner: Bool { household["role"].string == "owner" }
    var canEdit: Bool { isOwner || household["role"].string == "editor" }
    var signedIn: Bool { authenticated }
    var queuedCount: Int {
        var count = entries.count
        for home in session["households"].array where home.id != household.id {
            if let saved = try? local.read(session["userId"].string, home.id) { count += saved.entries.count }
        }
        return count
    }
    var scope: String {
        let identity = session["userId"].string + "." + household.id
        return server.isHosted ? identity : server.namespace + "." + identity
    }
    private func perform(_ path: String, _ key: Credential, _ method: String, _ body: Data?) async throws -> JSON {
        if let fixture { return try await fixture(path, key.token, method, body) }
        return try await http.send(path, credential: key, method: method, body: body)
    }
    func money(_ amount: Int, _ currency: String? = nil) -> String {
        let code = currency ?? self.currency
        let language = preferenceValue(self, "language")
        let format = Decimal.FormatStyle.Currency(
            code: code, locale: language.isEmpty ? .current : Locale(identifier: language))
        return units(amount, code).formatted(
            preferenceValue(self, "currency") == "code" ? format.presentation(.isoCode) : format)
    }
    func account(_ id: String) -> JSON { indexes["accounts"]?[id] ?? .null }
    func category(_ id: String) -> JSON { indexes["categories"]?[id] ?? .null }
    func evaluate(_ name: String, _ args: [JSON]) throws -> JSON { try engine.call(name, args) }
    private func summary(_ ledger: JSON) throws -> JSON {
        try evaluate("summary", [ledger, .string(day), .string(today)])
    }
    private func use(_ ledger: JSON, at date: Date, resetPeriod: Bool = false) throws {
        guard !ledger["settings"]["currency"].string.isEmpty, case .int = ledger["revision"] else {
            throw BudgetFailure("Unable to open this budget. Refresh and try again.")
        }
        let newToday = householdDay(ledger)
        if resetPeriod || day == today { day = newToday }
        today = newToday
        let report = try summary(ledger)
        for key in ["accounts", "categories"] {
            indexes[key] = Dictionary(ledger[key].array.map { ($0.id, $0) }, uniquingKeysWith: { _, v in v })
        }
        data = ledger
        result = report
        updated = date
    }
    private func persist() throws {
        guard !data.isNull, !household.id.isEmpty, !session["userId"].string.isEmpty else { return }
        try local.save(
            Snapshot(session: session, household: household, ledger: data, entries: entries, updated: updated))
        updateWidgets()
    }
    // Complete the historical pass once per confirmed revision. The server
    // rechecks both sides before committing. Queue replays always go first.
    @ObservationIgnored private var scannedRevision: Int?
    private(set) var transferScanIssue: String?
    private func scanTransfers() async throws {
        let revision = data["revision"].int
        guard authenticated, canEdit, online, scannedRevision != revision,
            result["transferMatches"]["needsScan"].bool,
            entries.isEmpty, result["conflicts"].array.isEmpty
        else { return }
        transferScanIssue = nil
        let payload = try payload(["kind": "matchTransfers"])
        do {
            let latest = try await send("/actions", "POST", payload)
            try use(latest, at: .now)
            scannedRevision = revision
            try persist()
        } catch let failure as ServiceError where failure.status == 409 {
            // Imports can finish without changing the revision. Retry on the next refresh.
            try use(try await request("/data"), at: .now)
            try persist()
        } catch let failure as ServiceError where [400, 422].contains(failure.status) {
            // Keep reading the confirmed ledger while the hosted service is being updated.
            scannedRevision = revision
            transferScanIssue =
                failure.message == "Unknown budget edit."
                ? "Automatic matching needs an update to the Budget service." : failure.message
        }
    }
    private func clearSelection() {
        widgets?.clear()
        scannedRevision = nil
        transferScanIssue = nil
        generation = UUID()
        household = .null
        data = .null
        result = .null
        indexes.removeAll()
        entries = []
        updated = .distantPast
    }
    private func lock() {
        if !household.id.isEmpty { widgets?.set(false, for: scope) }
        expiry?.cancel()
        clearSelection()
        authenticated = false
        credential = nil
        session = .null
        vault.clear()
        server = .hosted
    }
    private func authorize(_ key: Credential) {
        server = key.server
        credential = key
        if !server.isHosted { invitation = nil }
        authenticated = true
        expiry?.cancel()
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, key.expires.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self?.checkExpiry()
        }
    }
    func checkExpiry() {
        if let credential, credential.expires <= Date() {
            lock()
            error = "Your session expired. Sign in again to continue."
        }
    }
    func start() async {
        guard !restored else { return }
        restored = true
        monitor?.pathUpdateHandler = { [weak self] p in
            Task { @MainActor in
                guard let self else { return }
                if p.status != .satisfied { self.online = false } else if !self.online { await self.refresh() }
            }
        }
        monitor?.start(queue: DispatchQueue(label: "Budget.network"))
        guard let key = vault.load(), key.expires > Date() else { widgets?.clear(); return }
        authorize(key)
        do {
            if let snap = try local.read(key.user, key.household) {
                try validate(snap.session, for: key)
                guard snap.session["households"].array.contains(where: { $0.id == key.household }) else {
                    throw BudgetFailure("Refresh to verify your household.")
                }
                session = snap.session
                household = snap.household
                entries = snap.entries
                try use(snap.ledger, at: snap.updated, resetPeriod: true)
            }
        } catch { self.error = "Couldn’t open the saved budget. \(error.localizedDescription)" }
        if data.isNull { widgets?.clear() }
        await refresh()
    }
    /// The password or installation key never leaves the authentication client.
    /// Only a verified, short-lived session can be persisted.
    func signIn(_ value: Credential) async throws {
        try Task.checkCancellation()
        guard !busy, !signedIn, value.validToken else {
            throw BudgetFailure("Sign-in expired. Start again.")
        }
        busy = true
        defer { busy = false }
        let next = try await perform("/api/session", value, "GET", nil)
        try Task.checkCancellation()
        guard value.validToken else { throw BudgetFailure("Sign-in expired. Start again.") }
        var key = value
        try validate(next, for: key)
        key.user = next["userId"].string
        try vault.save(key)
        authorize(key)
        online = true
        do {
            try await loadAccess(verified: next)
        } catch let error as URLError where showsConnectionRecovery(error) {
            // The signed-in root presents a persistent retry action.
        } catch {
            self.error = error.localizedDescription
        }
    }
    func signOut() async {
        guard !busy else { return }
        let key = credential
        let user = session["userId"].string
        let previous = local
        lock()
        invitation = nil
        online = true
        if !user.isEmpty {
            do { try previous.prune(user, keeping: []) } catch { self.error = error.localizedDescription }
        }
        if let key { _ = try? await perform("/api/logout", key, "POST", nil) }
    }
    func receive(_ input: String) {
        guard server.isHosted else {
            error = "Sign out of this server before using a Phooey invitation."
            return
        }
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        var raw = text
        if let url = URL(string: text), url.scheme != nil {
            guard
                url.user == nil, url.password == nil, url.port == nil, ["", "/"].contains(url.path),
                (url.scheme == "https" && url.host == "budget.phooey.foo")
                    || (url.scheme == "phooeybudget" && url.host == "invite")
            else {
                error = "Enter a hosted Phooey invitation. For a self-hosted server, open its link to get a member key."
                return
            }
            raw = (url.fragment ?? url.query ?? "").replacingOccurrences(of: "invite=", with: "")
        }
        guard raw.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
            error = "Paste a valid household invitation link."
            return
        }
        invitation = raw
    }
    func respond(to token: String, accept: Bool) async {
        guard !busy, authenticated, server.isHosted else { return }
        busy = true
        defer { busy = false }
        do {
            let answer = try await request(
                accept ? "/api/accept" : "/api/decline", method: "POST", body: ["token": .string(token)])
            invitation = nil
            try await loadAccess(preferred: answer["householdId"].string)
        } catch { self.error = error.localizedDescription }
    }

    func request(_ path: String, method: String = "GET", body: JSON? = nil) async throws -> JSON {
        try await send(path, method, try body?.encoded())
    }
    private func send(_ path: String, _ method: String, _ bytes: Data?) async throws -> JSON {
        checkExpiry()
        guard let key = credential else { throw BudgetFailure("Sign in to Budget.") }
        let identity = generation
        let route = path.hasPrefix("/api/") ? path : "/api/households/" + household.id + path
        do {
            let response = try await perform(route, key, method, bytes)
            guard generation == identity else { throw CancellationError() }
            online = true
            return response
        } catch {
            guard generation == identity else { throw CancellationError() }
            if let server = error as? ServiceError {
                if server.status == 401 { lock() }
                if server.status == 404 && path.hasPrefix("/data") {
                    let removed = household.id
                    clearSelection()
                    try local.prune(key.user, keeping: session["households"].array.map(\.id).filter { $0 != removed })
                }
            }
            if let e = error as? URLError, e.code != .cancelled { online = false }
            throw error
        }
    }
    private func showsConnectionRecovery(_ error: URLError) -> Bool {
        authenticated && data.isNull && !online && [
            .notConnectedToInternet, .networkConnectionLost, .cannotConnectToHost, .cannotFindHost, .timedOut
        ].contains(error.code)
    }

    func refresh(_ preferred: String? = nil) async {
        checkExpiry()
        guard !busy, authenticated else { return }
        busy = true
        defer { busy = false }
        do { try await loadAccess(preferred: preferred) } catch is CancellationError {} catch let e as URLError
            where e.code == .cancelled || !data.isNull || showsConnectionRecovery(e)
        {} catch { self.error = error.localizedDescription }
    }
    private func validate(_ next: JSON, for key: Credential) throws {
        let uid = next["userId"].string
        guard uid.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil,
            next["hosted"] == .bool(key.server.isHosted), key.user.isEmpty || key.user == uid,
            case .array(let homes) = next["households"],
            key.server.isHosted || homes.map(\.id) == ["local"],
            Set(homes.map(\.id)).count == homes.count,
            homes.allSatisfy({
                $0.id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
                    && ["viewer", "editor", "owner"].contains($0["role"].string)
            })
        else { throw BudgetFailure("Sign in again to verify your household.") }
    }
    private func loadAccess(preferred: String? = nil, verified: JSON? = nil) async throws {
        let next: JSON
        if let verified { next = verified } else { next = try await request("/api/session") }
        guard var key = credential else { throw CancellationError() }
        do { try validate(next, for: key) } catch {
            lock()
            throw error
        }
        let uid = next["userId"].string
        let homes = next["households"].array
        let target = homes.first { $0.id == preferred } ?? homes.first { $0.id == key.household } ?? homes.first
        if target?.id != household.id { clearSelection() }
        session = next
        key.user = uid
        key.household = target?.id ?? ""
        credential = key
        household = target ?? .null
        try vault.save(key)
        try local.prune(uid, keeping: homes.map(\.id))
        guard let target else { return }
        if data.isNull, let saved = try local.read(uid, target.id) {
            entries = saved.entries
            try use(saved.ledger, at: saved.updated, resetPeriod: true)
        }
        let previous = data
        let v = try await request(previous.isNull ? "/data" : "/data?knownRevision=\(previous["revision"].int)")
        if v["unchanged"].bool && today == householdDay(data) {
            updated = Date()
        } else {
            try use(v["unchanged"].bool ? previous : v, at: .now, resetPeriod: previous.isNull)
        }
        try persist()
        if canEdit {
            try await drain()
            try await scanTransfers()
        }
    }

    func save(_ action: JSON) async throws {
        guard !busy else { throw BudgetFailure("Wait for the current update to finish, then save again.") }
        guard canEdit else { throw BudgetFailure("Only an Editor or Owner can change this budget.") }
        busy = true
        defer { busy = false }
        checkExpiry()
        guard authenticated else { throw BudgetFailure("Sign in again to save.") }
        let entry = action["value"]
        let isNew =
            action["kind"] == "transaction"
            && ((entry["type"] == "income" && entry["amount"].int > 0)
                || (entry["type"] == "expense" && entry["amount"].int < 0))
            && !entry.id.isEmpty && !data["transactions"].array.contains { $0.id == entry.id }
            && entry["refundOf"].isNull && entry["occurrence"].isNull
        if isNew {
            guard !entries.contains(where: { $0.id == entry.id }) else {
                throw BudgetFailure("This entry is already waiting to sync.")
            }
            _ = try evaluate("preview", [data, action, .string(day), .string(today)])
            var item = QueuedEntry(entry, in: data)
            if online { item.submitted = try payload(action) }
            entries.append(item)
            do { try persist() } catch {
                entries.removeLast()
                throw error
            }
            if online {
                do { try await drain() } catch is URLError { return }
            }
            return
        }
        guard online else {
            throw BudgetFailure("Reconnect to make this change. You can still record a new expense or income.")
        }
        let body = try payload(action)
        let response: JSON
        do { response = try await send("/actions", "POST", body) } catch let issue as ServiceError
            where issue.status == 409
        {
            try await loadAccess()
            throw BudgetFailure("This budget changed. Check the latest amounts before saving again.")
        } catch let e as URLError where e.code != .cancelled {
            response = try await send("/actions", "POST", body)
        }
        try use(response, at: .now)
        try persist()
    }
    private func payload(_ action: JSON) throws -> Data {
        let input: JSON = ["action": action, "requestKey": .string(newID()), "revision": data["revision"]]
        return try input.encoded()
    }
    // Save the exact payload *before* the first send. A timeout could mean
    // the server committed but the response never arrived.
    private func drain(approved: String? = nil) async throws {
        guard online && canEdit else { return }
        for item in entries {
            guard let i = entries.firstIndex(where: { $0.id == item.id }) else { continue }
            let override = item.id == approved
            if !override && item.warning != nil { continue }
            if override && data["transactions"].array.contains(where: { $0.id == item.id }) {
                entries[i].warning =
                    "This purchase is already in the register. Compare the records before removing this local entry."
                entries[i].possibleMatch = item.id
                try persist()
                continue
            }
            if item.submitted == nil {
                if !override, let issue = item.check(data) {
                    entries[i].warning = issue.reason
                    entries[i].possibleMatch = issue.match
                    try persist()
                    continue
                }
                entries[i].submitted = try payload(["kind": "transaction", "value": item.entry])
                try persist()
            }
            guard let bytes = entries[i].submitted else { continue }
            do {
                let updated = try await send("/actions", "POST", bytes)
                try use(updated, at: .now)
                entries.remove(at: i)
                try persist()
            } catch let issue as ServiceError where [400, 403, 409, 422].contains(issue.status) {
                entries[i].submitted = nil
                entries[i].warning = issue.message
                try persist()
                if issue.status == 409 {
                    try use(try await request("/data"), at: .now)
                    try persist()
                }
                if issue.status == 403 { break }
            }
        }
    }
    func resolve(_ item: QueuedEntry, keep: Bool) async {
        guard !busy, let i = entries.firstIndex(where: { $0.id == item.id }) else { return }
        busy = true
        defer { busy = false }
        do {
            if keep {
                guard online && canEdit else { throw BudgetFailure("Reconnect with edit access to post this entry.") }
                try await loadAccess()
                try await drain(approved: item.id)
            } else {
                if let match = item.possibleMatch, !data["transactions"].array.contains(where: { $0.id == match }) {
                    entries[i].warning = "This match changed. Check the register or try posting the entry again."
                    entries[i].possibleMatch = nil
                    try persist()
                    return
                }
                let removed = entries.remove(at: i)
                do { try persist() } catch {
                    entries.insert(removed, at: i)
                    throw error
                }
            }
        } catch { self.error = error.localizedDescription }
    }
}
