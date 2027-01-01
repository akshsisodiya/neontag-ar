import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import UIKit

/// While somebody plays, a swipe from the bottom or a side edge first shows the bar and only the next one leaves the app: the thumbs are there.
final class RootViewController: UIViewController {
  private var playing = false

  init() {
    super.init(nibName: nil, bundle: nil)
    // Posted by RCTNeonTagEdges.mm, on the main thread.
    NotificationCenter.default.addObserver(
      self, selector: #selector(playEdges(_:)), name: Notification.Name("NeonTagPlayEdges"), object: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("not made from a storyboard")
  }

  @objc private func playEdges(_ note: Notification) {
    playing = (note.object as? NSNumber)?.boolValue ?? false
    setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
  }

  override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
    playing ? [.bottom, .left, .right] : []
  }

  // React Native's own controller asks its StatusBar component. App.tsx always hides the bar.
  override var prefersStatusBarHidden: Bool { true }
}

class SceneDelegate: RCTDefaultReactNativeFactoryDelegate, UIWindowSceneDelegate {
  var window: UIWindow?
  var reactNativeFactory: RCTReactNativeFactory?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene else {
      return
    }

    dependencyProvider = RCTAppDependencyProvider()
    reactNativeFactory = RCTReactNativeFactory(delegate: self)
    window = UIWindow(windowScene: windowScene)
    
    #if DEBUG
    let devMenuConfiguration = RCTDevMenuConfiguration(
      devMenuEnabled: true,
      shakeGestureEnabled: true,
      keyboardShortcutsEnabled: true
    )
    reactNativeFactory?.devMenuConfiguration = devMenuConfiguration
    #endif
    
    reactNativeFactory?.startReactNative(
      withModuleName: "NeonTag",
      in: window,
      initialProperties: startProperties(),
      connectionOptions: connectionOptions
    )
  }

  /// App.tsx shows the version in Settings; version and model stand in the report for testers.
  private func startProperties() -> [String: Any] {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "?"
    let build = info?["CFBundleVersion"] as? String ?? "0"
    var system = utsname()
    uname(&system)
    let model = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix(while: { $0 != 0 }), as: UTF8.self) }
    return ["versionName": "\(version) (\(build))", "versionCode": Int(build) ?? 1, "deviceModel": model]
  }

  // A phone that falls asleep in the lobby or in a match loses its connection and then its place in the room.
  func sceneDidBecomeActive(_ scene: UIScene) {
    UIApplication.shared.isIdleTimerDisabled = true
  }

  func sceneWillResignActive(_ scene: UIScene) {
    UIApplication.shared.isIdleTimerDisabled = false
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    RCTLinkingManager.scene(scene, openURLContexts: URLContexts)
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.scene(scene, continue: userActivity)
  }

  override func createRootViewController() -> UIViewController {
    RootViewController()
  }

  override func bundleURL() -> URL? {
    #if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}
