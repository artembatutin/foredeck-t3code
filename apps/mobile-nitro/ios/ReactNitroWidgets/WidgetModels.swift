import Foundation
import SwiftUI

enum WidgetAppGroup {
  static let suiteName = "group.com.t3tools.nitrotrial"

  static var urlScheme: String {
    (Bundle.main.object(forInfoDictionaryKey: "APP_URL_SCHEME") as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .nilIfEmpty ?? "t3nitro"
  }

  static func readJSON<T: Decodable>(_ type: T.Type, forKind kind: String) -> T? {
    guard let defaults = UserDefaults(suiteName: suiteName),
      let raw = defaults.string(forKey: "t3.widget.\(kind)"),
      let data = raw.data(using: .utf8)
    else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func decodeJSON<T: Decodable>(_ type: T.Type, from raw: String?) -> T? {
    guard let raw, let data = raw.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  static func deepLinkURL(from path: String?) -> URL? {
    guard let path, path.hasPrefix("/"), !path.hasPrefix("//") else { return nil }
    return URL(string: "\(urlScheme)://\(path.dropFirst())")
  }
}

extension String {
  var nilIfEmpty: String? { isEmpty ? nil : self }
}

// MARK: - Subscription Usage Payload

struct WidgetPalette: Codable, Hashable, Sendable {
  var background: String
  var foreground: String
  var secondary: String
  var track: String
  var danger: String
}

struct WidgetTheme: Codable, Hashable, Sendable {
  var mode: String
  var light: WidgetPalette
  var dark: WidgetPalette
}

struct SubscriptionUsageText: Codable, Hashable, Sendable {
  var refresh: String?
  var noSessionLimit: String?
  var noWeeklyLimit: String?
  var subscriptionRemaining: String?
  var percentLeft: String?
  var windowPercentLeft: String?
  var left: String?
  var notApplicable: String?
  var openApp: String?
  var noLimits: String?
  var asOf: String?
  var tapToConnect: String?
  var providerAccessibility: String?
  var windowAccessibility: String?
  var moreInApp: [String: String]?
}

struct SubscriptionUsageWindow: Codable, Hashable, Sendable, Identifiable {
  var kind: String?
  var label: String
  var remaining: Int
  var reset: String

  var id: String { "\(kind ?? ""):\(label)" }
}

struct SubscriptionUsageProvider: Codable, Hashable, Sendable, Identifiable {
  var name: String
  var detail: String
  var windows: [SubscriptionUsageWindow]
  var expiresAt: Double
  var totalWindows: Int?

  var id: String { name }
}

struct SubscriptionUsagePayload: Codable, Hashable, Sendable {
  var theme: WidgetTheme?
  var url: String?
  var text: SubscriptionUsageText?
  var checkedAt: Double
  var providers: [SubscriptionUsageProvider]
}

// MARK: - Color Hex Helper

extension Color {
  init(hex: String) {
    let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    var int: UInt64 = 0
    Scanner(string: cleaned).scanHexInt64(&int)
    let r, g, b, a: UInt64
    switch cleaned.count {
    case 6:
      (r, g, b, a) = ((int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF, 255)
    case 8:
      (r, g, b, a) = ((int >> 24) & 0xFF, (int >> 16) & 0xFF, (int >> 8) & 0xFF, int & 0xFF)
    default:
      (r, g, b, a) = (128, 128, 128, 255)
    }
    self.init(
      .sRGB,
      red: Double(r) / 255.0,
      green: Double(g) / 255.0,
      blue: Double(b) / 255.0,
      opacity: Double(a) / 255.0
    )
  }
}

struct T3MarkLogo: View {
  let height: CGFloat
  let color: Color

  var body: some View {
    Image("T3Mark")
      .renderingMode(.template)
      .resizable()
      .aspectRatio(contentMode: .fit)
      .frame(width: height * 1.5, height: height)
      .foregroundStyle(color)
  }
}
