import Foundation

struct AlertWords {
  let common: Fields
  let push: Fields
  let clock: (Int64) -> String
  private static let tokens = #/\{\{([a-z]+)\}\}/#

  private var categories: [String: String] {
    (common["notifications"] as? Fields)?["category"] as? [String: String] ?? [:]
  }
  var categoryNames: Set<String> { Set(categories.keys) }

  /// Loads Apple's first preferred locale with English as the resource fallback.
  static func load(bundle: Bundle = .main, locale: Locale = .current) -> AlertWords? {
    let languages: [String?] = [
      Locale.preferredLanguages.first, locale.language.languageCode?.identifier, "en",
    ]
    // Reads the bundled dictionary for one locale.
    func read(_ name: String, locale: String) -> Fields? {
      guard
        let url = bundle.url(
          forResource: name, withExtension: "json",
          subdirectory: "HomePushWords/\(locale)"),
        let data = try? Data(contentsOf: url)
      else { return nil }
      return try? JSONSerialization.jsonObject(with: data) as? Fields
    }
    for language in languages.compactMap({ $0 }) {
      if let common = read("common", locale: language), let push = read("push", locale: language) {
        let clock = DateFormatter()
        clock.locale = locale
        clock.timeStyle = .short
        return AlertWords(common: common, push: push) { ms in
          clock.string(from: Date(timeIntervalSince1970: Double(ms) / 1_000))
        }
      }
    }
    return nil
  }

  /// Finds a notification word or whole-string i18next reference.
  func word(_ key: String) -> String {
    resolve(push[key] as? String ?? "")
  }

  /// Resolves the same whole-string common references as Kotlin.
  private func resolve(_ text: String) -> String {
    guard text.hasPrefix("$t("), text.hasSuffix(")") else { return text }
    return text.dropFirst(3).dropLast().split(separator: ".").reduce(common as Any?) {
      ($0 as? Fields)?[String($1)]
    } as? String ?? text
  }

  /// Replaces matches from the template only, leaving any tokens in user supplied names literal.
  private func fill(_ template: String, _ args: [String: String]) -> String {
    var result = ""
    var start = template.startIndex
    for match in template.matches(of: Self.tokens) {
      result += template[start..<match.range.lowerBound]
      result += args[String(match.1)] ?? String(match.0)
      start = match.range.upperBound
    }
    return result + template[start...]
  }

  /// Reads a Kotlin-compatible detail timestamp without treating a JSON boolean as a number.
  private func timestamp(_ value: Any?) -> Int64? {
    guard let n = value as? NSNumber, Envelope.boolean(n) == nil else { return nil }
    let rounded = n.doubleValue.rounded(.towardZero)
    if rounded >= Double(Int64.max) { return .max }
    if rounded <= Double(Int64.min) { return .min }
    return Int64(exactly: rounded)
  }

  /// Applies the shared alert wording rules to authenticated content and the phone's home name.
  func text(_ alert: Alert, home: String?, received: Int64) -> (title: String, body: String) {
    let happened =
      timestamp(alert.detail["endedAtMs"]) ?? timestamp(alert.detail["openedAtMs"]) ?? alert.time
    var args = [
      "time": clock(alert.kind == "hub_unreachable" ? received - 180_000 : happened),
      "device": alert.names["device"] ?? word("device"),
    ]
    let category = categories[alert.category] ?? word("unknownTitle")
    let missed = alert.kind == "door_changes_missed"
    let title: String
    let template: String
    if let custom = push[alert.kind] as? [String: String] {
      title = resolve(custom["title"] ?? "")
      if missed, let start = timestamp(alert.detail["windowStartMs"]),
        let end = timestamp(alert.detail["windowEndMs"]), start > 0, start < end
      {
        args["start"] = clock(start)
        args["end"] = clock(end)
        template = resolve(custom["between"] ?? "")
      } else {
        template = resolve(custom["body"] ?? "")
      }
    } else {
      switch alert.kind {
      case "countdown_started", "countdown":
        (title, template) = (category, word("countdown"))
      case "alarm", "late_report_sirens", "late_report_notification":
        (title, template) = (category, word("alarm"))
      default:
        let history = common["history"] as? Fields
        let label =
          (history?["decision"] as? Fields)?[alert.kind]
          ?? (history?["event"] as? Fields)?[alert.kind]
        if let label = label as? String {
          let stem = String(label.reversed().drop(while: { $0 == "." }).reversed())
          (title, template) = (
            category, stem + (alert.names["device"] == nil ? "." : ": {{device}}.")
          )
        } else {
          (title, template) = (word("unknownTitle"), word("unknown"))
        }
      }
    }
    var body = fill(template, args)
    if alert.delayed { body += " " + (missed ? word("delayedOnly") : fill(word("delayed"), args)) }
    if let home { body = fill(word("home"), ["body": body, "home": home]) }
    return (title, body)
  }
}
