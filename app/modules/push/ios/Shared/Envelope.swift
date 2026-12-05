import CoreFoundation
import CryptoKit
import Foundation

struct Alert {
  let hub: String
  let seq: Int64
  let time: Int64
  let kind: String
  let category: String
  let device: Int64?
  let critical: Bool
  let armed: Bool
  let delayed: Bool
  let names: [String: String]
  let detail: Fields
  let action: String?
}

struct PushTarget {
  let hub: String
  let key: Data
}

/// Opens the fixed-size relay envelope and validates the authenticated plaintext.
enum Envelope {
  private static let form = #/^1\.([0-9a-f]{16})\.([A-Za-z0-9_-]{1744})$/#
  private static let identity = #/^[a-z2-7]{26}$/#

  /// Authenticates the key id and payload before a field can affect display or stored state.
  static func open(
    _ h: String, lookup: (String) throws -> PushTarget?, categories: Set<String>
  ) throws -> Alert? {
    guard h.utf8.count == 1763, let match = h.wholeMatch(of: form),
      let target = try lookup(String(match.1)), target.key.count == 32,
      let id = hex(String(match.1)), let sealed = base64URL(String(match.2)),
      let box = try? ChaChaPoly.SealedBox(combined: sealed)
    else { return nil }
    let aad = Data("hsn-push/1\u{0}".utf8) + id
    guard
      let plain = try? ChaChaPoly.open(
        box, using: SymmetricKey(data: target.key), authenticating: aad),
      let mark = plain.lastIndex(where: { $0 != 0 }), mark > plain.startIndex,
      plain[mark] == 0x80,
      String(data: plain[..<mark], encoding: .utf8) != nil,
      let content = try? JSONSerialization.jsonObject(with: Data(plain[..<mark])) as? Fields,
      let alert = parse(content, categories: categories), alert.hub == target.hub
    else { return nil }
    return alert
  }

  /// Resolves one home, with its pending key accepted during registration's confirmation window.
  static func target(_ id: String, in records: [String: Fields]) -> PushTarget? {
    var found: PushTarget?
    for (hub, record) in records {
      for generation in ["pending", "active"] {
        guard let value = record[generation] as? Fields, let body = value["body"] as? Fields,
          body["keyId"] as? String == id
        else { continue }
        guard found == nil, let encoded = body["key"] as? String,
          let key = base64URL(encoded)
        else { return nil }
        found = PushTarget(hub: hub, key: key)
        break
      }
    }
    return found
  }

  /// Decodes the protocol's unpadded base64url encoding.
  static func base64URL(_ value: String) -> Data? {
    let standard = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(
      of: "_", with: "/")
    return Data(
      base64Encoded: standard + String(repeating: "=", count: (4 - standard.utf8.count % 4) % 4))
  }

  /// Decodes the byte pairs used in the routing id and the public test vectors.
  static func hex(_ value: String) -> Data? {
    let bytes = Array(value.utf8)
    guard bytes.count.isMultiple(of: 2) else { return nil }
    var result = Data()
    for index in stride(from: 0, to: bytes.count, by: 2) {
      guard let byte = UInt8(String(decoding: bytes[index..<(index + 2)], as: UTF8.self), radix: 16)
      else { return nil }
      result.append(byte)
    }
    return result
  }

  /// Distinguishes JSON booleans from NSNumber's bridged integers.
  static func boolean(_ value: Any?) -> Bool? {
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
  }

  /// Accepts only integral protocol numbers in the specified JavaScript-safe range.
  private static func integer(_ value: Any?, max: Int64 = 9_007_199_254_740_991) -> Int64? {
    guard let n = value as? NSNumber, boolean(n) == nil else { return nil }
    let d = n.doubleValue
    guard d >= 0, d <= Double(max), let integer = Int64(exactly: d) else { return nil }
    return integer
  }

  /// Counts Unicode code points, including combining marks and non-BMP characters.
  private static func bounded(_ value: String) -> Bool {
    (1...64).contains(value.unicodeScalars.count)
  }

  /// Validates the complete Android push schema, including optional detail and nullable fields.
  static func parse(_ content: Fields, categories: Set<String>) -> Alert? {
    let fields: Set<String> = ["v", "hub", "n", "delayed", "names", "actions", "armed"]
    let keys = Set(content.keys)
    guard keys == fields || keys == fields.union(["detail"]),
      integer(content["v"]) == 1,
      let hub = content["hub"] as? String, hub.wholeMatch(of: identity) != nil,
      let n = content["n"] as? Fields,
      Set(n.keys) == ["seq", "atMs", "clockOk", "kind", "category", "critical", "device", "cause"],
      let seq = integer(n["seq"]), let time = integer(n["atMs"]), boolean(n["clockOk"]) != nil,
      let kind = n["kind"] as? String, bounded(kind),
      let category = n["category"] as? String, categories.contains(category),
      n["cause"] is NSNull || integer(n["cause"]) != nil,
      let critical = boolean(n["critical"]), let armed = boolean(content["armed"]),
      let delayed = boolean(content["delayed"]),
      let names = content["names"] as? [String: String],
      Set(names.keys).isSubset(of: ["device", "person", "client", "mode", "schedule"]),
      names.values.allSatisfy(bounded),
      let actions = content["actions"] as? [String], actions.count <= 1,
      actions.allSatisfy({ $0 == "disarm" || $0 == "armAway" })
    else { return nil }
    let device = integer(n["device"], max: 4_294_967_295)
    guard n["device"] is NSNull || (device ?? 0) > 0 else { return nil }
    let detail = content["detail"] ?? Fields()
    guard let detail = detail as? Fields,
      detail.allSatisfy({ key, value in
        bounded(key) && (value is String || (value as? NSNumber)?.doubleValue.isFinite == true)
      })
    else { return nil }
    return Alert(
      hub: hub, seq: seq, time: time, kind: kind, category: category, device: device,
      critical: critical, armed: armed, delayed: delayed, names: names, detail: detail,
      action: actions.first)
  }
}
