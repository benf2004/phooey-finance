import Foundation

#if !BUDGET_UI_TESTS
    @testable import PhooeyBudget
#endif

/// Only the test targets include this resource. Move the captured month to
/// the current period so search, charts and recurring entries stay testable.
final class TestHousehold {
    static func load(includeTransfers: Bool = false) throws -> JSON {
        let url = Bundle(for: TestHousehold.self).url(forResource: "Household", withExtension: "json")!
        let decoded = try JSONDecoder().decode(JSON.self, from: Data(contentsOf: url))
        let today = householdDay(decoded)
        let calendar = Calendar(identifier: .gregorian)
        let anchor = dayDate("2026-12-01")
        let month = dayDate(String(today.prefix(7)) + "-01")
        let delta = calendar.dateComponents([.month], from: anchor, to: month).month!
        func move(_ value: JSON) -> JSON {
            switch value {
            case .object(let map): return .object(map.mapValues(move))
            case .array(let list): return .array(list.map(move))
            case .string(let day) where day.count == 10 && day.hasPrefix("2026-"):
                if day >= "2026-12-23" {
                    let offset = calendar.dateComponents([.day], from: dayDate("2026-12-23"), to: dayDate(day)).day!
                    return .string(shifted(today, by: offset))
                }
                let key = isoDay(calendar.date(byAdding: .month, value: delta, to: dayDate(day))!)
                return .string(min(today, key))
            default: return value
            }
        }
        var data = move(decoded)
        if !includeTransfers {
            data["transactions"] = .array(
                data["transactions"].array.filter {
                    !$0.id.hasPrefix("card-") && !$0.id.hasPrefix("savings-")
                })
        }
        return data
    }
}
