import XCTest

@testable import HomePushRules

final class ActionReceiptTests: XCTestCase {
  /// A forged or repeated OS response cannot run the action.
  func testClaimsOnlyTheIssuedReceipt() {
    var home = HomeState()
    let tag = "home/1"
    let display = Display(tag: tag, cancel: nil, critical: false)
    home.attach(
      ActionReceipt(request: "request", nonce: "nonce", action: "disarm", seq: 1), to: display)
    XCTAssertFalse(home.claimAction(tag: tag, request: "other", nonce: "nonce", action: "disarm"))
    XCTAssertFalse(home.claimAction(tag: tag, request: "request", nonce: "other", action: "disarm"))
    XCTAssertFalse(
      home.claimAction(tag: tag, request: "request", nonce: "nonce", action: "armAway"))
    XCTAssertFalse(
      home.claimAction(tag: "other/1", request: "request", nonce: "nonce", action: "disarm"))
    XCTAssertTrue(home.claimAction(tag: tag, request: "request", nonce: "nonce", action: "disarm"))
    XCTAssertFalse(home.claimAction(tag: tag, request: "request", nonce: "nonce", action: "disarm"))
  }

  /// Replacing a countdown invalidates its button before the alarm is displayed.
  func testInvalidatesReplacedButton() {
    var home = HomeState()
    let countdown = "home/countdown/1"
    home.attach(
      ActionReceipt(request: "request", nonce: "nonce", action: "disarm", seq: 1),
      to: Display(tag: countdown, cancel: nil, critical: true))
    home.attach(nil, to: Display(tag: "home/2", cancel: countdown, critical: true))
    XCTAssertFalse(
      home.claimAction(tag: countdown, request: "request", nonce: "nonce", action: "disarm"))
  }
}
