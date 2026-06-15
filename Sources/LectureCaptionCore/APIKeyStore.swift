import Foundation
import Security

public protocol APIKeyStore {
    func loadAPIKey() throws -> String
    func saveAPIKey(_ apiKey: String) throws
    func deleteAPIKey() throws
}

public enum APIKeyStoreError: LocalizedError, Equatable {
    case unexpectedStatus(OSStatus)
    case invalidData

    public var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status):
            "Keychain 操作失败：\(status)"
        case .invalidData:
            "Keychain 中的 API Key 数据格式无效"
        }
    }
}

public final class KeychainAPIKeyStore: APIKeyStore {
    private let service: String
    private let account: String

    public init(
        service: String = "com.lecturecaption.api-key",
        account: String = "siliconflow"
    ) {
        self.service = service
        self.account = account
    }

    public func loadAPIKey() throws -> String {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)

        if status == errSecItemNotFound {
            return ""
        }

        guard status == errSecSuccess else {
            throw APIKeyStoreError.unexpectedStatus(status)
        }

        guard
            let data = item as? Data,
            let apiKey = String(data: data, encoding: .utf8)
        else {
            throw APIKeyStoreError.invalidData
        }

        return apiKey
    }

    public func saveAPIKey(_ apiKey: String) throws {
        let trimmed = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            try deleteAPIKey()
            return
        }

        let data = Data(trimmed.utf8)
        try deleteAPIKey()

        var attributes = baseQuery()
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw APIKeyStoreError.unexpectedStatus(status)
        }
    }

    public func deleteAPIKey() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw APIKeyStoreError.unexpectedStatus(status)
        }
    }

    private func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }
}

public final class InMemoryAPIKeyStore: APIKeyStore {
    private var apiKey: String

    public init(apiKey: String = "") {
        self.apiKey = apiKey
    }

    public func loadAPIKey() throws -> String {
        apiKey
    }

    public func saveAPIKey(_ apiKey: String) throws {
        self.apiKey = apiKey
    }

    public func deleteAPIKey() throws {
        apiKey = ""
    }
}
