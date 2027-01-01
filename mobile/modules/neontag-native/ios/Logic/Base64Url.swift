import Foundation

/// Base64 for addresses, without padding: 32 bytes are 43 characters (isKey in shared/account.ts).
func base64Url(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}
