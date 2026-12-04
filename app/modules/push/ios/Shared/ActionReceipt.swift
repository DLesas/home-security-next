import Foundation

struct ActionReceipt: Codable {
  static let disarmCategory = "HomePush.disarm"
  static let armAwayCategory = "HomePush.armAway"
  static let tagField = "homePushTag"
  static let receiptField = "homePushReceipt"

  let request: String
  let nonce: String
  let action: String
  let seq: Int64

  var category: String { action == "disarm" ? Self.disarmCategory : Self.armAwayCategory }
}

extension HomeState {
  /// Invalidates older buttons on a replaced notification and saves the new button, if present.
  mutating func attach(_ receipt: ActionReceipt?, to display: Display) {
    var saved = actions ?? [:]
    if let replaced = display.cancel { saved.removeValue(forKey: replaced) }
    saved[display.tag] = receipt
    if shown.count == HomeState.retained, let oldest = shown.first {
      saved = saved.filter { $0.value.seq >= oldest }
    }
    actions = saved
  }

  /// Claims only the button issued for this delivery and prevents a second execution.
  mutating func claimAction(
    tag: String, request: String, nonce: String, action: String
  ) -> Bool {
    guard let receipt = actions?[tag], receipt.request == request,
      receipt.nonce == nonce, receipt.action == action
    else { return false }
    actions?.removeValue(forKey: tag)
    return true
  }
}
