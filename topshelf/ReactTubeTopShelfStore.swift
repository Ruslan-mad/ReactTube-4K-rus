import Foundation
import Security
import TVServices

public enum ReactTubeTopShelfStore {
    public static let keychainService =
        Bundle.main.infoDictionary?["ReactTubeTopShelfKeychainService"] as? String
            ?? "com.reacttube.community.topshelf"
    public static let keychainAccessGroup =
        Bundle.main.infoDictionary?["ReactTubeTopShelfAccessGroup"] as? String
            ?? "$(AppIdentifierPrefix)com.reacttube.community.topshelf.shared"
    public static let keychainAccount = "content.v1"

    @discardableResult
    public static func sync(jsonString: String?) -> Bool {
        guard let jsonString,
              let snapshot = TopShelfSnapshot.decode(jsonString),
              let data = snapshot.encodedData else {
            return clear()
        }

        let query = keychainQuery
        let update = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ] as CFDictionary
        let updateStatus = SecItemUpdate(query as CFDictionary, update)
        if updateStatus == errSecSuccess {
            notifyContentChanged()
            return true
        }
        guard updateStatus == errSecItemNotFound else {
            logKeychainStatus("update", updateStatus)
            notifyContentChanged()
            return false
        }

        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] =
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(add as CFDictionary, nil)
        if addStatus == errSecSuccess {
            notifyContentChanged()
            return true
        }
        if addStatus == errSecDuplicateItem {
            let retryStatus = SecItemUpdate(query as CFDictionary, update)
            if retryStatus == errSecSuccess {
                notifyContentChanged()
                return true
            }
            logKeychainStatus("retry update", retryStatus)
        } else {
            logKeychainStatus("add", addStatus)
        }
        notifyContentChanged()
        return false
    }

    @discardableResult
    public static func clear() -> Bool {
        let status = SecItemDelete(keychainQuery as CFDictionary)
        notifyContentChanged()
        guard status == errSecSuccess || status == errSecItemNotFound else {
            logKeychainStatus("delete", status)
            return false
        }
        return true
    }

    static func load() -> TopShelfSnapshot? {
        var query = keychainQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data else {
            if status != errSecItemNotFound { logKeychainStatus("read", status) }
            return nil
        }
        return TopShelfSnapshot.decode(data)
    }

    private static var keychainQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrAccessGroup as String: keychainAccessGroup,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
        ]
    }

    private static func notifyContentChanged() {
        TVTopShelfContentProvider.topShelfContentDidChange()
    }

    private static func logKeychainStatus(_ operation: String, _ status: OSStatus) {
        NSLog("ReactTube Top Shelf Keychain %@ failed: %d", operation, status)
    }
}
