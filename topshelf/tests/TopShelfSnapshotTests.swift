import Foundation

@main
struct TopShelfSnapshotTests {
    static func main() throws {
        let valid = snapshot()
        guard let decoded = TopShelfSnapshot.decode(valid.encodedData!) else {
            fatalError("valid v1 snapshot was rejected")
        }
        precondition(decoded.items.count == 24)
        let refreshedAt = Date(timeIntervalSince1970: Double(decoded.updatedAt) / 1_000)
        let fresh = decoded.rotatedItems(now: refreshedAt)
        let first = decoded.rotatedItems(now: refreshedAt.addingTimeInterval(6 * 60 * 60))
        let next = decoded.rotatedItems(now: refreshedAt.addingTimeInterval(12 * 60 * 60))
        precondition(fresh.first?.id == decoded.items.first?.id, "fresh snapshot did not start at item zero")
        precondition(Set(first.map(\.id)).count == 12, "rotation returned duplicate videos")
        precondition(Set(first.map(\.id)) != Set(next.map(\.id)), "six-hour rotation did not change the selected set")
        precondition(next.first?.id == fresh.first?.id, "rotation did not wrap at the snapshot boundary")

        let small = snapshot(itemCount: 6)
        let smallAnchor = Date(timeIntervalSince1970: Double(small.updatedAt) / 1_000)
        let smallFresh = small.rotatedItems(now: smallAnchor)
        let smallNext = small.rotatedItems(now: smallAnchor.addingTimeInterval(6 * 60 * 60))
        precondition(smallFresh.map(\.title) == (0..<6).map { "Видео \($0)" })
        precondition(smallNext.map(\.title) == ["Видео 2", "Видео 3", "Видео 4", "Видео 5", "Видео 0", "Видео 1"])

        let extraTopLevelKey = try jsonWithExtraTopLevelKey()
        let extraItemKey = try jsonWithExtraItemKey()
        precondition(TopShelfSnapshot.decode(extraTopLevelKey) == nil)
        precondition(TopShelfSnapshot.decode(extraItemKey) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(itemCount: 0).encodedData!) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(itemCount: 37).encodedData!) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(duplicateIDs: true).encodedData!) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(badID: true).encodedData!) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(badImageURL: true).encodedData!) == nil)
        precondition(TopShelfSnapshot.decode(snapshot(enabled: false).encodedData!) == nil)
        print("Top Shelf snapshot tests passed")
    }

    private static func snapshot(
        itemCount: Int = 24,
        enabled: Bool = true,
        duplicateIDs: Bool = false,
        badID: Bool = false,
        badImageURL: Bool = false
    ) -> TopShelfSnapshot {
        let cards = (0..<itemCount).map { index in
            TopShelfCard(
                id: badID && index == 0 ? "short-id" : String(format: "v%010d", duplicateIDs ? 0 : index),
                title: "Видео \(index)",
                channel: "Канал",
                imageURL: badImageURL && index == 0
                    ? "http://i.ytimg.com/vi/test/hqdefault.jpg"
                    : "https://i.ytimg.com/vi/video\(index)/hqdefault.jpg"
            )
        }
        return TopShelfSnapshot(v: 1, enabled: enabled, updatedAt: 1_900_000_000_000, items: cards)
    }

    private static func jsonWithExtraTopLevelKey() throws -> Data {
        let snapshot = snapshot()
        var object = try JSONSerialization.jsonObject(with: snapshot.encodedData!) as! [String: Any]
        object["accessToken"] = "must-not-be-accepted"
        return try JSONSerialization.data(withJSONObject: object)
    }

    private static func jsonWithExtraItemKey() throws -> Data {
        let snapshot = snapshot()
        var object = try JSONSerialization.jsonObject(with: snapshot.encodedData!) as! [String: Any]
        var items = object["items"] as! [[String: Any]]
        items[0]["account"] = "must-not-be-accepted"
        object["items"] = items
        return try JSONSerialization.data(withJSONObject: object)
    }
}
