import AuthenticationServices
import Foundation
import Network
import Observation

@MainActor @Observable final class BudgetStore {
    private(set) var data: JSON = .null
    private(set) var result: JSON = .null
    private(set) var session: JSON = .null
    private(set) var household: JSON = .null
    private(set) var today = isoDay(.now)
    private(set) var online = true
    private(set) var busy = false
    private(set) var isDemo = false
    private(set) var entries: [QueuedEntry] = []
    private(set) var updated = Date.distantPast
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
    @ObservationIgnored private let local: LocalLedger
    @ObservationIgnored private let vault: any CredentialStorage
    typealias Sender = @MainActor (String, String, String, Data?) async throws -> JSON
    @ObservationIgnored private let perform: Sender
    @ObservationIgnored private let monitor: NWPathMonitor?

    init(
        local: LocalLedger = LocalLedger(), vault: any CredentialStorage = SessionVault(),
        monitor: NWPathMonitor? = NWPathMonitor(),
        perform: @escaping Sender = { try await Hosted.send($0, token: $1, method: $2, body: $3) }
    ) {
        self.local = local
        self.vault = vault
        self.monitor = monitor
        self.perform = perform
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
    var signedIn: Bool { authenticated || isDemo }
    var queuedCount: Int {
        var count = entries.count
        for home in session["households"].array where home.id != household.id {
            if let saved = try? local.read(session["userId"].string, home.id) { count += saved.entries.count }
        }
        return count
    }
    var scope: String { session["userId"].string + "." + household.id }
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
        guard !isDemo, !data.isNull, !household.id.isEmpty, !session["userId"].string.isEmpty else { return }
        try local.save(
            Snapshot(session: session, household: household, ledger: data, entries: entries, updated: updated))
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
        expiry?.cancel()
        clearSelection()
        authenticated = false
        credential = nil
        session = .null
        if !isDemo { vault.clear() }
    }
    private func authorize(_ key: Credential) {
        credential = key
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
                guard let self, !self.isDemo else { return }
                if p.status != .satisfied { self.online = false } else if !self.online { await self.refresh() }
            }
        }
        monitor?.start(queue: DispatchQueue(label: "Budget.network"))
        #if DEBUG
            if monitor != nil && ProcessInfo.processInfo.arguments.contains("-sample") {
                sample()
                return
            }
        #endif
        guard let key = vault.load(), key.expires > Date() else { return }
        authorize(key)
        do {
            if let snap = try local.read(key.user, key.household) {
                session = snap.session
                household = snap.household
                entries = snap.entries
                try use(snap.ledger, at: snap.updated, resetPeriod: true)
            }
        } catch { self.error = "Couldn’t open the saved budget. \(error.localizedDescription)" }
        await refresh()
    }
    func sample() {
        guard !signedIn, !busy else { return }
        do {
            let ledger = try evaluate("sampleHousehold", [])
            let home: JSON = ["id": "demo", "role": "owner", "name": "Parker household"]
            try use(ledger, at: .now, resetPeriod: true)
            household = home
            session = ["userId": "demo", "name": "Sample", "households": [home]]
            isDemo = true
            online = true
            error = nil
        } catch { self.error = error.localizedDescription }
    }
    func replaceDemo(_ ledger: JSON) throws {
        guard isDemo else { throw BudgetFailure("Only the sample can be changed locally.") }
        var copy = ledger
        copy["revision"] = .int(data["revision"].int + 1)
        try use(copy, at: .now)
    }
    func signIn() async {
        guard !busy, !signedIn else { return }
        busy = true
        defer { busy = false }
        do {
            let key = try await BudgetSignIn().start(invite: invitation)
            let value = Credential(token: key.token, expires: key.expires)
            try vault.save(value)
            authorize(value)
            try await loadAccess()
        } catch is CancellationError {} catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
        } catch {
            self.error = error.localizedDescription
        }
    }
    func signOut() async {
        guard !busy else { return }
        let key = credential
        let user = session["userId"].string
        lock()
        isDemo = false
        invitation = nil
        if !user.isEmpty && user != "demo" {
            do { try local.prune(user, keeping: []) } catch { self.error = error.localizedDescription }
        }
        if let key { _ = try? await perform("/api/logout", key.token, "POST", nil) }
        online = true
    }
    func receive(_ input: String) {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        var raw = text
        if let url = URL(string: text), url.scheme != nil {
            guard
                (url.scheme == "https" && url.host == "budget.phooey.foo")
                    || (url.scheme == "phooeybudget" && url.host == "invite")
            else { return }
            raw = (url.fragment ?? url.query ?? "").replacingOccurrences(of: "invite=", with: "")
        }
        guard raw.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
            error = "Paste a valid household invitation link."
            return
        }
        invitation = raw
    }
    func respond(to token: String, accept: Bool) async {
        guard !busy, authenticated else { return }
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
        guard !isDemo else { throw BudgetFailure("Sign in to use this service with a hosted household.") }
        checkExpiry()
        guard let key = credential else { throw BudgetFailure("Sign in to Budget.") }
        let identity = generation
        let route = path.hasPrefix("/api/") ? path : "/api/households/" + household.id + path
        do {
            let response = try await perform(route, key.token, method, bytes)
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
    func refresh(_ preferred: String? = nil) async {
        checkExpiry()
        guard !busy, authenticated else { return }
        busy = true
        defer { busy = false }
        do { try await loadAccess(preferred: preferred) } catch is CancellationError {} catch let e as URLError
            where e.code == .cancelled || !data.isNull
        {} catch { self.error = error.localizedDescription }
    }
    private func loadAccess(preferred: String? = nil) async throws {
        let next = try await request("/api/session")
        guard var key = credential else { throw CancellationError() }
        let uid = next["userId"].string
        guard !uid.isEmpty, next["hosted"].bool, key.user.isEmpty || key.user == uid else {
            lock()
            throw BudgetFailure("Sign in again to verify your household.")
        }
        guard case .array(let homes) = next["households"],
            homes.allSatisfy({ !$0.id.isEmpty && ["viewer", "editor", "owner"].contains($0["role"].string) })
        else {
            throw BudgetFailure("Couldn’t verify household access. Please refresh.")
        }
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
        if isDemo {
            let preview = try evaluate("preview", [data, action, .string(day), .string(today)])
            try use(preview["data"], at: .now)
            return
        }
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
