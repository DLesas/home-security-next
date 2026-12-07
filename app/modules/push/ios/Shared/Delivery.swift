import Foundation

struct Display {
  let tag: String
  let cancel: String?
  let critical: Bool
}

extension Alert {
  /// Gives the app only the authenticated fields used to open a page.
  var tapFields: Fields {
    var fields: Fields = ["kind": kind, "category": category]
    // UserNotifications requires property-list values, so a missing device is omitted.
    fields["device"] = device
    return fields
  }
}

extension HomeState {
  /// Selects the same display identity, deduplication and loudness as Kotlin's receiver.
  func display(_ alert: Alert) -> Display? {
    let relayAlert = alert.seq == 0 && ["hub_unreachable", "hub_back"].contains(alert.kind)
    guard !(relayAlert ? relay == alert.kind : shown.contains(alert.seq)) else { return nil }
    let countdown = alert.device.map { "\(alert.hub)/countdown/\($0)" }
    let tag =
      relayAlert
      ? "\(alert.hub)/relay"
      : (alert.category == "countdown" ? countdown : nil) ?? "\(alert.hub)/\(alert.seq)"
    let critical: Bool
    switch alert.kind {
    case "hub_unreachable": critical = armed
    case "hub_back": critical = false
    default: critical = alert.critical
    }
    return Display(
      tag: tag, cancel: alert.category == "alarm" ? countdown : nil, critical: critical)
  }

  /// Records the latest delivered state and the greatest 500 shown sequences for this home.
  mutating func record(_ alert: Alert) {
    armed = alert.armed
    seq = alert.seq
    if alert.seq == 0 { relay = alert.kind }
    if !shown.contains(alert.seq) {
      shown.insert(alert.seq, at: shown.firstIndex(where: { $0 > alert.seq }) ?? shown.endIndex)
      if shown.count > Self.retained { shown.removeFirst() }
    }
  }
}
