import UIKit

/// Shows the running camera like CSS `object-fit: cover`, scaled by `zoom` around the centre; the front camera mirrored.
/// The layer belongs to CameraSession and moves to the view that is on the screen.
@objc(NTCameraPreviewView)
public final class CameraPreviewView: UIView {
  @objc public var zoom: CGFloat = 1 {
    didSet { if zoom != oldValue { place() } }
  }

  private weak var preview: CALayer?

  override public init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .black
    clipsToBounds = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  func show(_ layer: CALayer) {
    preview = layer
    self.layer.addSublayer(layer)
    place()
  }

  override public func layoutSubviews() {
    super.layoutSubviews()
    place()
  }

  override public func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      VisionController.shared.attachPreview(self)
    } else {
      VisionController.shared.detachPreview(self)
    }
  }

  private func place() {
    guard let preview, preview.superlayer === layer else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // Not `frame`: it is undefined for a layer with a transform.
    preview.bounds = CGRect(origin: .zero, size: bounds.size)
    preview.position = CGPoint(x: bounds.midX, y: bounds.midY)
    preview.setAffineTransform(CGAffineTransform(scaleX: zoom, y: zoom))
    CATransaction.commit()
  }
}
