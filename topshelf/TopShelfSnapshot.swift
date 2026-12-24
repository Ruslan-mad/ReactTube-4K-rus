import Foundation

struct TopShelfCard: Codable, Equatable {
    let id: String
    let title: String
    let channel: String
    let imageURL: String
}

struct TopShelfSnapshot: Codable, Equatable {
    let v: Int
    let enabled: Bool
    let updatedAt: Int64
    let items: [TopShelfCard]

    static let minimumCardCount = 1
    static let maximumCardCount = 36
    static let displayedCardCount = 12
    private static let maximumPayloadBytes = 64 * 1024

    static func decode(_ data: Data) -> TopShelfSnapshot? {
        guard data.count <= maximumPayloadBytes,
              let object = try? JSONSerialization.jsonObject(with: data),
              let root = object as? [String: Any],
              Set(root.keys) == Set(["v", "enabled", "updatedAt", "items"]),
              let items = root["items"] as? [[String: Any]],
              items.allSatisfy({ Set($0.keys) == Set(["id", "title", "channel", "imageURL"]) }),
              let snapshot = try? JSONDecoder().decode(TopShelfSnapshot.self, from: data),
              snapshot.isValid else {
            return nil
        }
        return snapshot
    }

    static func decode(_ json: String) -> TopShelfSnapshot? {
        guard let data = json.data(using: .utf8) else { return nil }
        return decode(data)
    }

    var encodedData: Data? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try? encoder.encode(self)
    }

    var isValid: Bool {
        guard v == 1,
              enabled,
              updatedAt > 0,
              items.count >= Self.minimumCardCount,
              items.count <= Self.maximumCardCount else {
            return false
        }

        var identifiers = Set<String>()
        return items.allSatisfy { card in
            Self.isValidVideoID(card.id)
                && !card.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && card.title.count <= 240
                && card.channel.count <= 160
                && Self.isAllowedImageURL(card.imageURL)
                && identifiers.insert(card.id).inserted
        }
    }

    func rotatedItems(now: Date = Date()) -> [TopShelfCard] {
        guard !items.isEmpty else { return [] }
        let count = min(Self.displayedCardCount, items.count)
        let sixHourWindowMs: Double = 6 * 60 * 60 * 1_000
        let elapsedWindows = max(
            0,
            Int64((now.timeIntervalSince1970 * 1_000 - Double(updatedAt)) / sixHourWindowMs)
        )
        let step = items.count > Self.displayedCardCount
            ? Self.displayedCardCount
            : max(1, items.count / 3)
        let start = Int(
            ((elapsedWindows % Int64(items.count)) * Int64(step)) % Int64(items.count)
        )
        return (0..<count).map { items[(start + $0) % items.count] }
    }

    static func isValidVideoID(_ value: String) -> Bool {
        guard value.utf8.count == 11 else { return false }
        return value.utf8.allSatisfy { byte in
            (byte >= 48 && byte <= 57)
                || (byte >= 65 && byte <= 90)
                || (byte >= 97 && byte <= 122)
                || byte == 45
                || byte == 95
        }
    }

    private static func isAllowedImageURL(_ value: String) -> Bool {
        guard value.utf8.count <= 1024,
              let components = URLComponents(string: value),
              components.scheme?.lowercased() == "https",
              components.user == nil,
              components.password == nil,
              let host = components.host?.lowercased() else {
            return false
        }

        return host == "i.ytimg.com"
            || host.hasSuffix(".ytimg.com")
            || host == "yt3.ggpht.com"
            || host.hasSuffix(".ggpht.com")
            || host == "googleusercontent.com"
            || host.hasSuffix(".googleusercontent.com")
    }
}
