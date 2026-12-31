#import "RCTNeonTagMotion.h"

#if __has_include(<NeonTagNative/NeonTagNative-Swift.h>)
#import <NeonTagNative/NeonTagNative-Swift.h>
#else
#import "NeonTagNative-Swift.h"
#endif

/** After a reload the old module may shut down when the new one runs already: only the newest one may stop the sensor then. */
static __weak RCTNeonTagMotion *currentOwner;

@implementation RCTNeonTagMotion {
  NTMotionController *_controller;
}

+ (NSString *)moduleName
{
  return @"NeonTagMotion";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if (self = [super init]) {
    _controller = NTMotionController.shared;
    @synchronized(RCTNeonTagMotion.class) {
      currentOwner = self;
      [_controller stop];
    }
  }
  return self;
}

- (void)invalidate
{
  @synchronized(RCTNeonTagMotion.class) {
    if (currentOwner == self) {
      [_controller stop];
    }
  }
}

- (NSNumber *)start
{
  return @([_controller start]);
}

- (NSNumber *)stop
{
  [_controller stop];
  return @YES;
}

// JS thread. The bytes of `target` are only valid during this call.
- (NSNumber *)readSamples:(RCTArrayBuffer *)target
{
  void *bytes = target.mutableBytes;
  return bytes ? @([_controller readSamplesInto:bytes capacity:(NSInteger)target.length]) : @0;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagMotionSpecJSI>(params);
}

@end
