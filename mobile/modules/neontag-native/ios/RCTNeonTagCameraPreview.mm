#import "RCTNeonTagCameraPreview.h"

#import <react/renderer/components/NeonTagNativeSpec/ComponentDescriptors.h>
#import <react/renderer/components/NeonTagNativeSpec/Props.h>
#import <react/renderer/components/NeonTagNativeSpec/RCTComponentViewHelpers.h>

#if __has_include(<NeonTagNative/NeonTagNative-Swift.h>)
#import <NeonTagNative/NeonTagNative-Swift.h>
#else
#import "NeonTagNative-Swift.h"
#endif

using namespace facebook::react;

@interface RCTNeonTagCameraPreview () <RCTNeonTagCameraPreviewViewProtocol>
@end

@implementation RCTNeonTagCameraPreview {
  NTCameraPreviewView *_preview;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider
{
  return concreteComponentDescriptorProvider<NeonTagCameraPreviewComponentDescriptor>();
}

// The view owns a camera layer: do not keep it in the recycle pool.
+ (BOOL)shouldBeRecycled
{
  return NO;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps = std::make_shared<const NeonTagCameraPreviewProps>();
    _props = defaultProps;
    _preview = [[NTCameraPreviewView alloc] initWithFrame:self.bounds];
    self.contentView = _preview;
  }
  return self;
}

- (void)updateProps:(const Props::Shared &)props oldProps:(const Props::Shared &)oldProps
{
  const auto &next = static_cast<const NeonTagCameraPreviewProps &>(*props);
  // Also false for NaN.
  _preview.zoom = next.zoom >= 1 ? next.zoom : 1;
  [super updateProps:props oldProps:oldProps];
}

@end
