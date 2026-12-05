import Darwin
import Foundation
import Security

typealias Fields = [String: Any]

struct HomeState: Codable {
  static let retained = 500
  var armed = false
  var seq: Int64?
  var relay: String?
  var shown: [Int64] = []
  var actions: [String: ActionReceipt]?
}

struct PushState: Codable {
  var homes: [String: HomeState] = [:]
  var names: [String: String] = [:]
}

enum StorageFailure: Error {
  case configuration, lock, keychain
}

/// Serializes app and extension changes in the App Group. Only the shared Keychain holds keys.
struct PushStore {
  let directory: URL
  let group: String
  static let service = "HomePush.registrations"

  /// Opens the shared container using the same group as the keychain access group.
  init(bundle: Bundle = .main) throws {
    guard let group = bundle.object(forInfoDictionaryKey: "HomePushGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { throw StorageFailure.configuration }
    self.group = group
    directory = container.appendingPathComponent("HomePush", isDirectory: true)
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    var location = directory
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try location.setResourceValues(values)
  }

  /// Locks a stable inode while either process reads or changes shared records.
  func locked<T>(_ run: () throws -> T) throws -> T {
    let path = directory.appendingPathComponent("lock").path
    let file = open(path, O_CREAT | O_RDWR | O_CLOEXEC, S_IRUSR | S_IWUSR)
    guard file >= 0 else { throw StorageFailure.lock }
    defer { close(file) }
    guard flock(file, LOCK_EX) == 0 else { throw StorageFailure.lock }
    return try run()
  }

  private var stateFile: URL { directory.appendingPathComponent("state.json") }

  /// Reads the current metadata inside a shared lock. Missing state is the first launch.
  func state() throws -> PushState {
    do {
      return try JSONDecoder().decode(PushState.self, from: Data(contentsOf: stateFile))
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      return PushState()
    }
  }

  /// Replaces metadata atomically so process termination cannot leave half a record.
  func save(_ state: PushState) throws {
    try JSONEncoder().encode(state).write(
      to: stateFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /// Selects this module's own device-only registrations, optionally for just one home.
  private func query(_ hub: String? = nil) -> Fields {
    var result: Fields = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrAccessGroup as String: group,
      kSecAttrService as String: Self.service,
    ]
    if let hub { result[kSecAttrAccount as String] = hub }
    return result
  }

  /// Reads the active and pending records exactly as the JS lifecycle last wrote them.
  func keys(_ hub: String) throws -> Fields {
    try locked {
      var search = query(hub)
      search[kSecReturnData as String] = true
      var item: CFTypeRef?
      let status = SecItemCopyMatching(search as CFDictionary, &item)
      if status == errSecItemNotFound { return ["active": NSNull(), "pending": NSNull()] }
      guard status == errSecSuccess, let data = item as? Data else { throw StorageFailure.keychain }
      return try registration(data)
    }
  }

  /// Gets keychain rows for receiver lookup while the caller holds the shared lock.
  func registrations() throws -> [String: Fields] {
    var search = query()
    search[kSecReturnData as String] = true
    search[kSecReturnAttributes as String] = true
    search[kSecMatchLimit as String] = kSecMatchLimitAll
    var items: CFTypeRef?
    let status = SecItemCopyMatching(search as CFDictionary, &items)
    if status == errSecItemNotFound { return [:] }
    guard status == errSecSuccess, let rows = items as? [Fields] else {
      throw StorageFailure.keychain
    }
    var records: [String: Fields] = [:]
    for row in rows {
      guard let hub = row[kSecAttrAccount as String] as? String,
        let data = row[kSecValueData as String] as? Data
      else { throw StorageFailure.keychain }
      records[hub] = try registration(data)
    }
    return records
  }

  /// Decodes a complete registration without putting its contents in an error.
  private func registration(_ data: Data) throws -> Fields {
    guard let value = try? JSONSerialization.jsonObject(with: data) as? Fields else {
      throw StorageFailure.keychain
    }
    return value
  }

  /// Writes both generations together and makes them available after the first unlock.
  func writeKeys(_ hub: String, _ keys: Fields) throws {
    guard JSONSerialization.isValidJSONObject(keys),
      let data = try? JSONSerialization.data(withJSONObject: keys)
    else {
      throw StorageFailure.keychain
    }
    try locked {
      var search = query(hub)
      let changes = [kSecValueData as String: data]
      var status = SecItemUpdate(search as CFDictionary, changes as CFDictionary)
      if status == errSecItemNotFound {
        search[kSecValueData as String] = data
        search[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        status = SecItemAdd(search as CFDictionary, nil)
      }
      guard status == errSecSuccess else { throw StorageFailure.keychain }
    }
  }

  /// Updates the foreground arming state without replacing notification history.
  func arm(_ hub: String, _ armed: Bool) throws {
    try locked {
      var value = try state()
      value.homes[hub, default: HomeState()].armed = armed
      try save(value)
    }
  }

  /// Replaces home names together so the receiver always sees one authoritative list.
  func homes(_ names: [String: String]) throws {
    try locked {
      var value = try state()
      value.names = names
      try save(value)
    }
  }

  /// Consumes a button minted by the extension and returns its authenticated home.
  func claimAction(tag: String, request: String, nonce: String, action: String) throws -> String? {
    guard let hub = tag.split(separator: "/").first.map(String.init) else { return nil }
    return try locked {
      var value = try state()
      guard
        value.homes[hub]?.claimAction(tag: tag, request: request, nonce: nonce, action: action)
          == true
      else { return nil }
      try save(value)
      return hub
    }
  }

  /// Revokes the key before clearing metadata, so interrupted removal cannot reopen a push.
  func remove(_ hub: String) throws {
    try locked {
      let status = SecItemDelete(query(hub) as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else {
        throw StorageFailure.keychain
      }
      var value = try state()
      value.homes.removeValue(forKey: hub)
      value.names.removeValue(forKey: hub)
      try save(value)
    }
  }
}
