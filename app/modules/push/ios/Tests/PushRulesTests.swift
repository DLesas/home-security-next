import Foundation
import XCTest

@testable import HomePushRules

final class PushRulesTests: XCTestCase {
  private var module: URL {
    URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent()
  }

  /// Reads a JSON corpus without including raw vector keys in assertion messages.
  private func json(_ file: URL) throws -> Fields {
    let object = try JSONSerialization.jsonObject(with: Data(contentsOf: file))
    return try XCTUnwrap(object as? Fields)
  }

  /// Uses the same translation data and deterministic decimal clock as Kotlin's test.
  private func words() throws -> AlertWords {
    let locale = module.deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("locales/en")
    return try AlertWords(
      common: json(locale.appendingPathComponent("common.json")),
      push: json(locale.appendingPathComponent("push.json")),
      clock: { String($0) })
  }

  /// Opens a published fixture through the production CryptoKit decoder.
  private func open(_ row: Fields, hub: String, categories: Set<String>) throws -> Alert? {
    let key = try XCTUnwrap((row["key"] as? String).flatMap(Envelope.hex), "vector key is valid")
    let envelope = try XCTUnwrap(row["h"] as? String, "vector has an envelope")
    return try Envelope.open(
      envelope,
      lookup: { id in
        row["keyId"] as? String == id ? PushTarget(hub: hub, key: key) : nil
      }, categories: categories)
  }

  /// Reads output from the generator used by Gradle and verifies the published corpus.
  private func vectors() throws -> Fields {
    let path = try XCTUnwrap(
      ProcessInfo.processInfo.environment["HSN_PUSH_VECTORS"],
      "Set HSN_PUSH_VECTORS to the output of vectors.ts")
    return try json(URL(fileURLWithPath: path))
  }

  /// Checks both lines of every shared wording case through the production renderer.
  func testWordingCorpus() throws {
    let words = try words()
    let rows = try XCTUnwrap(
      json(module.appendingPathComponent("wording-cases.json"))["cases"] as? [Fields])
    XCTAssertFalse(rows.isEmpty)
    for row in rows {
      let name = row["name"] as? String ?? "wording case"
      let content = try XCTUnwrap(row["content"] as? Fields, name)
      let alert = try XCTUnwrap(Envelope.parse(content, categories: words.categoryNames), name)
      let received = try XCTUnwrap(row["receivedAtMs"] as? Int64, name)
      let text = words.text(alert, home: row["home"] as? String, received: received)
      XCTAssertEqual(text.title, row["title"] as? String, name)
      XCTAssertEqual(text.body, row["body"] as? String, name)
    }
  }

  /// The extension hands Expo only routing fields, using property-list values for UserNotifications.
  func testTapFields() throws {
    let words = try words()
    let rows = try XCTUnwrap(vectors()["seal"] as? [Fields])
    var hasDevice = false
    var noDevice = false
    for row in rows {
      let content = try XCTUnwrap(row["content"] as? Fields)
      let alert = try XCTUnwrap(Envelope.parse(content, categories: words.categoryNames))
      let fields = alert.tapFields
      XCTAssertEqual(fields["kind"] as? String, alert.kind)
      XCTAssertEqual(fields["category"] as? String, alert.category)
      XCTAssertEqual(fields["device"] as? Int64, alert.device)
      XCTAssertEqual(fields.count, alert.device == nil ? 2 : 3)
      XCTAssertTrue(PropertyListSerialization.propertyList(["body": fields], isValidFor: .binary))
      if alert.device == nil { noDevice = true } else { hasDevice = true }
    }
    XCTAssertTrue(hasDevice && noDevice)
  }

  /// Compares every field that can affect displayed or remembered alert content.
  func testOpensPublishedVectors() throws {
    let words = try words()
    let rows = try XCTUnwrap(vectors()["seal"] as? [Fields])
    XCTAssertFalse(rows.isEmpty)
    for row in rows {
      let name = row["name"] as? String ?? "accept vector"
      let content = try XCTUnwrap(row["content"] as? Fields, name)
      let hub = try XCTUnwrap(content["hub"] as? String, name)
      let notification = try XCTUnwrap(content["n"] as? Fields, name)
      let alert = try XCTUnwrap(open(row, hub: hub, categories: words.categoryNames), name)
      XCTAssertEqual(alert.hub, hub, name)
      XCTAssertEqual(alert.seq, notification["seq"] as? Int64, name)
      XCTAssertEqual(alert.time, notification["atMs"] as? Int64, name)
      XCTAssertEqual(alert.kind, notification["kind"] as? String, name)
      XCTAssertEqual(alert.category, notification["category"] as? String, name)
      XCTAssertEqual(alert.device, notification["device"] as? Int64, name)
      XCTAssertEqual(alert.critical, notification["critical"] as? Bool, name)
      XCTAssertEqual(alert.armed, content["armed"] as? Bool, name)
      XCTAssertEqual(alert.delayed, content["delayed"] as? Bool, name)
      XCTAssertEqual(alert.names, content["names"] as? [String: String], name)
      XCTAssertTrue(
        NSDictionary(dictionary: alert.detail).isEqual(to: content["detail"] as? Fields ?? [:]),
        name)
      XCTAssertEqual(alert.action, (content["actions"] as? [String])?.first, name)
      XCTAssertNil(
        try open(row, hub: String(repeating: "a", count: 26), categories: words.categoryNames), name
      )
      XCTAssertNil(
        try open(row, hub: hub, categories: words.categoryNames.subtracting([alert.category])), name
      )
    }
  }

  /// Runs each invalid envelope through the same key lookup and parser as the extension.
  func testRefusesPublishedVectors() throws {
    let words = try words()
    let corpus = try vectors()
    let good = try XCTUnwrap((corpus["seal"] as? [Fields])?.first?["content"] as? Fields)
    let hub = try XCTUnwrap(good["hub"] as? String)
    let rows = try XCTUnwrap(corpus["open"] as? [Fields])
    XCTAssertFalse(rows.isEmpty)
    for row in rows {
      XCTAssertNil(
        try open(row, hub: hub, categories: words.categoryNames),
        row["name"] as? String ?? "refusal")
    }
  }

  /// Ensures rollover keeps both targets and a routing id shared by two homes fails closed.
  func testKeyOverlapAndAmbiguity() throws {
    let row = try XCTUnwrap((vectors()["seal"] as? [Fields])?.first)
    let key = try XCTUnwrap((row["key"] as? String).flatMap(Envelope.hex))
    let keyId = try XCTUnwrap(row["keyId"] as? String)
    let encoded = key.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    let active = ["body": ["key": encoded, "keyId": keyId]]
    let pendingId = "0000000000000000"
    let pending = ["body": ["key": encoded, "keyId": pendingId]]
    let first: Fields = ["active": active, "pending": pending]
    XCTAssertEqual(Envelope.target(keyId, in: ["first": first])?.hub, "first")
    XCTAssertEqual(Envelope.target(pendingId, in: ["first": first])?.hub, "first")
    XCTAssertNil(Envelope.target(keyId, in: ["first": first, "other": ["pending": active]]))
    XCTAssertNil(Envelope.target(keyId, in: ["first": ["active": pending]]))
  }

  /// Uses the published sequence to cover loudness, deduplication, and same-device replacement.
  func testDisplayPolicy() throws {
    let words = try words()
    let rows = try XCTUnwrap(vectors()["seal"] as? [Fields])
    let alerts = try rows.map { row in
      let hub = try XCTUnwrap((row["content"] as? Fields)?["hub"] as? String)
      return try XCTUnwrap(open(row, hub: hub, categories: words.categoryNames))
    }
    let countdown = try XCTUnwrap(alerts.first { $0.category == "countdown" })
    let alarm = try XCTUnwrap(
      alerts.first { $0.category == "alarm" && $0.device == countdown.device })
    let unreachable = try XCTUnwrap(alerts.first { $0.kind == "hub_unreachable" })
    let back = try XCTUnwrap(alerts.first { $0.kind == "hub_back" })

    var state = HomeState()
    let first = try XCTUnwrap(state.display(countdown))
    XCTAssertTrue(first.critical)
    XCTAssertEqual(state.display(alarm)?.cancel, first.tag)
    XCTAssertEqual(state.display(unreachable)?.critical, false)
    state.record(countdown)
    XCTAssertTrue(state.armed)
    XCTAssertNil(state.display(countdown))
    XCTAssertEqual(state.display(unreachable)?.critical, true)
    state.record(unreachable)
    XCTAssertNil(state.display(unreachable))
    XCTAssertEqual(state.display(back)?.critical, false)
    state.record(back)
    XCTAssertNotNil(state.display(unreachable))
  }

  /// Retains the highest 500 positive sequences even when events arrive in reverse order.
  func testShownHistory() {
    var state = HomeState()
    for seq in (1...600).reversed() {
      state.record(
        Alert(
          hub: "home", seq: Int64(seq), time: 0, kind: "push_test", category: "hub",
          device: nil, critical: false, armed: false, delayed: false, names: [:], detail: [:],
          action: nil))
    }
    XCTAssertEqual(state.shown, (101...600).map(Int64.init))
    XCTAssertEqual(state.seq, 1)
    XCTAssertEqual(HomeState().shown.count, 0)
  }
}
