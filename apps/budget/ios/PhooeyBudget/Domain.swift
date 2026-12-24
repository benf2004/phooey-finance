import Foundation
import JavaScriptCore

struct BudgetFailure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// Preserve optional server fields across edits, including future fields the current
// app doesn't render. Never convert a ledger amount through floating-point text.
enum JSON: Codable, Hashable, Identifiable, Sendable, ExpressibleByStringLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByBooleanLiteral, ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral
{
    case string(String)
    case int(Int)
    case bool(Bool)
    case double(Double)
    case object([String: JSON])
    case array([JSON])
    case null
    init(stringLiteral value: String) { self = .string(value) }
    init(integerLiteral value: Int) { self = .int(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(dictionaryLiteral elements: (String, JSON)...) {
        self = .object(Dictionary(elements, uniquingKeysWith: { _, v in v }))
    }
    init(arrayLiteral elements: JSON...) { self = .array(elements) }
    var id: String { self["id"].string }
    var string: String {
        if case .string(let v) = self { return v }
        return ""
    }
    var int: Int {
        if case .int(let v) = self { return v }
        return 0
    }
    var double: Double {
        if case .double(let v) = self { return v }
        return Double(int)
    }
    var bool: Bool {
        if case .bool(let v) = self { return v }
        return false
    }
    var array: [JSON] {
        if case .array(let v) = self { return v }
        return []
    }
    var object: [String: JSON] {
        if case .object(let v) = self { return v }
        return [:]
    }
    var isNull: Bool {
        if case .null = self { return true }
        return false
    }
    subscript(_ key: String) -> JSON {
        get { object[key] ?? .null }
        set {
            var v = object
            v[key] = newValue
            self = .object(v)
        }
    }
    subscript(_ index: Int) -> JSON { array.indices.contains(index) ? array[index] : .null }
    mutating func remove(_ key: String) {
        var v = object
        v.removeValue(forKey: key)
        self = .object(v)
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let v = try? c.decode(String.self) {
            self = .string(v)
        } else if let v = try? c.decode(Int.self) {
            self = .int(v)
        } else if let v = try? c.decode(Bool.self) {
            self = .bool(v)
        } else if let v = try? c.decode(Double.self) {
            self = .double(v)
        } else if let v = try? c.decode([JSON].self) {
            self = .array(v)
        } else {
            self = .object(try c.decode([String: JSON].self))
        }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let v): try c.encode(v)
        case .int(let v): try c.encode(v)
        case .double(let v): try c.encode(v)
        case .string(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        }
    }
    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }
}

func newID() -> String { UUID().uuidString.lowercased() }

final class LedgerEngine {
    private let context: JSContext?
    private let invoke: JSValue?
    init(bundle: Bundle = Bundle(for: LedgerEngine.self)) {
        let js = JSContext()
        context = js
        let makeID: @convention(block) () -> String = { newID() }
        js?.setObject(makeID, forKeyedSubscript: "uuid" as NSString)
        js?.evaluateScript(
            """
            globalThis.crypto = {randomUUID: uuid};
            globalThis.structuredClone = value => JSON.parse(JSON.stringify(value));
            """)
        if let url = bundle.url(forResource: "BudgetEngine", withExtension: "js"),
            let source = try? String(contentsOf: url, encoding: .utf8)
        {
            js?.evaluateScript(source, withSourceURL: url)
        }
        invoke = js?.objectForKeyedSubscript("BudgetEngine")?.objectForKeyedSubscript("call")
    }
    func call(_ name: String, _ args: [JSON]) throws -> JSON {
        // Spreadsheet history compares serialized before/after rows. Swift dictionaries
        // have no stable order, so canonicalize keys before crossing into JavaScript.
        let request = String(decoding: try JSON.array(args).encoded(), as: UTF8.self)
        guard let value = invoke?.call(withArguments: [name, request]), value.isString, let text = value.toString()
        else {
            throw BudgetFailure("Budget calculations are unavailable. Reopen the app and try again.")
        }
        let response = try JSONDecoder().decode(JSON.self, from: Data(text.utf8))
        if !response["error"].isNull { throw BudgetFailure(response["error"].string) }
        return response["value"]
    }
}

private func scale(_ currency: String) -> Int {
    var digits: Int32 = 2
    var round: Double = 0
    if CFNumberFormatterGetDecimalInfoForCurrencyCode(currency as CFString, &digits, &round) { return Int(digits) }
    return 2
}
func units(_ amount: Int, _ currency: String) -> Decimal { Decimal(amount) / pow(10 as Decimal, scale(currency)) }
func moneyText(_ amount: Int, _ currency: String) -> String {
    units(amount, currency).formatted(.number.grouping(.never).precision(.fractionLength(scale(currency))))
}
func minorUnits(_ text: String, _ currency: String) -> Int? {
    var value = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "−", with: "-")
    if let sep = Locale.current.decimalSeparator, sep != "." { value = value.replacingOccurrences(of: sep, with: ".") }
    guard value.range(of: #"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$"#, options: .regularExpression) != nil,
        value.count <= 32, let parsed = Decimal(string: value, locale: Locale(identifier: "en_US_POSIX"))
    else { return nil }
    let scaled = parsed * pow(10 as Decimal, scale(currency))
    guard abs(scaled) <= 1_000_000_000_000 else { return nil }
    let raw = NSDecimalNumber(decimal: scaled).intValue
    return Decimal(raw) == scaled ? raw : nil
}
private func dayFormatter(_ zone: TimeZone = .current) -> DateFormatter {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = zone
    f.dateFormat = "yyyy-MM-dd"
    return f
}
private let isoFormatter = dayFormatter(.autoupdatingCurrent)
func isoDay(_ date: Date) -> String { isoFormatter.string(from: date) }
func dayDate(_ key: String) -> Date { isoFormatter.date(from: key) ?? Date() }
func householdDay(_ data: JSON, now: Date = .now) -> String {
    dayFormatter(TimeZone(identifier: data["settings"]["timeZone"].string) ?? .current).string(from: now)
}
func dayLabel(_ key: String) -> String {
    guard let d = isoFormatter.date(from: key) else { return key }
    return d.formatted(date: .abbreviated, time: .omitted)
}
func shifted(_ day: String, by days: Int) -> String {
    let date = dayDate(day)
    return isoDay(Calendar(identifier: .gregorian).date(byAdding: .day, value: days, to: date) ?? date)
}
