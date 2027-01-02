// swift-tools-version:5.9
// Only for tests: builds the camera-free Swift files (ios/Logic) and the shared C++ code, on macOS and Linux, without
// Xcode, CocoaPods or a phone: `swift test`. The app itself is built with CocoaPods (NeonTagNative.podspec).
import PackageDescription

let package = Package(
  name: "NeonTagLogic",
  targets: [
    .target(
      name: "NeonTagFrame", path: "cpp", exclude: ["test"], sources: ["neontag_finder.cpp", "neontag_frame.cpp", "neontag_outfit.cpp"], publicHeadersPath: ".",
      cxxSettings: [.unsafeFlags(["-ffp-contract=off"])]),
    .target(name: "NeonTagLogic", dependencies: ["NeonTagFrame"], path: "ios/Logic"),
    .testTarget(name: "NeonTagLogicTests", dependencies: ["NeonTagLogic", "NeonTagFrame"], path: "ios/Tests"),
  ],
  cxxLanguageStandard: .cxx20
)
