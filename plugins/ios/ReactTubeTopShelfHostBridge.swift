import Foundation

/// Copies the app's local Top Shelf snapshot from its defaults domain into a
/// keychain group that the separate Top Shelf extension can read.
@objc final class ReactTubeTopShelfHostBridge: NSObject {
  private static let defaultsKey = "ReactTubeTopShelf"
  private static var observer: NSObjectProtocol?
  private static var hasSyncedValue = false
  private static var lastSyncedValue: String?

  @objc static func start() {
    guard observer == nil else { return }
    observer = NotificationCenter.default.addObserver(
      forName: UserDefaults.didChangeNotification,
      object: UserDefaults.standard,
      queue: .main
    ) { _ in
      syncCurrentValue()
    }
    syncCurrentValue()
  }

  private static func syncCurrentValue() {
    let value = UserDefaults.standard.string(forKey: defaultsKey)
    guard !hasSyncedValue || value != lastSyncedValue else { return }
    if ReactTubeTopShelfStore.sync(jsonString: value) {
      lastSyncedValue = value
      hasSyncedValue = true
    }
  }
}
