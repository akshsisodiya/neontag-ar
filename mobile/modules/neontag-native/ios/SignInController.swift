import AuthenticationServices
import CryptoKit
import Security
import UIKit

/// Signing in through the system's own sheet with the browser inside, and small secrets in the Keychain. Used by RCTNeonTagSignIn.mm.
@objc(NTSignInController)
public final class SignInController: NSObject {
  @objc public static let shared = SignInController()

  // Main thread only.
  private var session: ASWebAuthenticationSession?
  private var waiting: ((String?, String?) -> Void)?
  /// Goes up with every sheet: an answer to an older one does not count.
  private var turn = 0

  /// Shows the sheet. `done` is called once: with the callback address, with two nils when the player closed the sheet, or with a problem.
  @objc public func open(_ address: String, scheme: String, done: @escaping (String?, String?) -> Void) {
    DispatchQueue.main.async { [self] in
      close()
      guard let url = URL(string: address), url.scheme == "https" || url.scheme == "http" else {
        done(nil, "not a web address")
        return
      }
      turn += 1
      let mine = turn
      let next = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
        DispatchQueue.main.async { self.finish(mine, callback?.absoluteString, Self.problem(error)) }
      }
      // Not private: who is signed in at Apple or Google in Safari only has to confirm.
      next.prefersEphemeralWebBrowserSession = false
      next.presentationContextProvider = self
      session = next
      waiting = done
      if !next.start() { finish(mine, nil, "the sheet did not open") }
    }
  }

  /// Closes the sheet, if there is one.
  @objc public func cancel() {
    DispatchQueue.main.async { [self] in close() }
  }

  private func close() {
    session?.cancel()
    finish(turn, nil, nil)
  }

  private func finish(_ which: Int, _ callback: String?, _ problem: String?) {
    guard which == turn, let done = waiting else { return }
    session = nil
    waiting = nil
    done(callback, problem)
  }

  private static func problem(_ error: Error?) -> String? {
    guard let error = error as NSError? else { return nil }
    if error.domain == ASWebAuthenticationSessionErrorDomain,
      error.code == ASWebAuthenticationSessionError.Code.canceledLogin.rawValue { return nil }
    return "\(error.domain) \(error.code)"
  }

  // MARK: keys

  /// Empty when the system gives no random bytes.
  @objc public func randomKey() -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { return "" }
    return base64Url(Data(bytes))
  }

  @objc(challengeOf:) public func challenge(of verifier: String) -> String {
    base64Url(Data(SHA256.hash(data: Data(verifier.utf8))))
  }

  // MARK: secrets

  private static func entry(_ key: String) -> [CFString: Any] {
    [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.lightops.app.signin", kSecAttrAccount: key]
  }

  @objc public func secret(_ key: String) -> String? {
    var query = Self.entry(key)
    query[kSecReturnData] = true
    query[kSecMatchLimit] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
    return String(data: data, encoding: .utf8)
  }

  @objc public func setSecret(_ key: String, value: String) -> Bool {
    removeSecret(key)
    var item = Self.entry(key)
    item[kSecValueData] = Data(value.utf8)
    // Stays on this phone: not in iCloud Keychain and not in a backup for another phone.
    item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
  }

  @discardableResult
  @objc public func removeSecret(_ key: String) -> Bool {
    let status = SecItemDelete(Self.entry(key) as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }
}

extension SignInController: ASWebAuthenticationPresentationContextProviding {
  public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    return windows.first { $0.isKeyWindow } ?? windows.first ?? ASPresentationAnchor()
  }
}
