import Foundation
import TVServices

@objc(ContentProvider)
final class ContentProvider: TVTopShelfContentProvider {
    override func loadTopShelfContent(
        completionHandler: @escaping (TVTopShelfContent?) -> Void
    ) {
        guard let snapshot = ReactTubeTopShelfStore.load() else {
            completionHandler(nil)
            return
        }

        let items = snapshot.rotatedItems().compactMap(makeTopShelfItem)
        guard !items.isEmpty else {
            completionHandler(nil)
            return
        }

        let section = TVTopShelfItemCollection(items: items)
        section.title = "Рекомендации"
        completionHandler(TVTopShelfSectionedContent(sections: [section]))
    }

    private func makeTopShelfItem(_ card: TopShelfCard) -> TVTopShelfSectionedItem? {
        guard let imageURL = URL(string: card.imageURL),
              var components = URLComponents(string: "reacttube://watch") else {
            return nil
        }
        components.queryItems = [URLQueryItem(name: "v", value: card.id)]
        guard let actionURL = components.url else { return nil }

        let item = TVTopShelfSectionedItem(identifier: card.id)
        item.title = card.title
        item.imageShape = .hdtv
        item.setImageURL(imageURL, for: .screenScale1x)
        item.setImageURL(imageURL, for: .screenScale2x)
        let action = TVTopShelfAction(url: actionURL)
        item.displayAction = action
        item.playAction = action
        return item
    }
}
