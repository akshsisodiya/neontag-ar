#import "RCTNeonTagSound.h"

#if __has_include(<NeonTagNative/NeonTagNative-Swift.h>)
#import <NeonTagNative/NeonTagNative-Swift.h>
#else
#import "NeonTagNative-Swift.h"
#endif

@implementation RCTNeonTagSound

+ (NSString *)moduleName
{
  return @"NeonTagSound";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (void)invalidate
{
  [NTSoundController.shared stopAll];
}

- (void)prepare:(NSArray *)names
{
  [NTSoundController.shared prepare:names];
}

- (void)play:(NSString *)name volume:(double)volume
{
  [NTSoundController.shared play:name volume:volume];
}

- (void)stopAll
{
  [NTSoundController.shared stopAll];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagSoundSpecJSI>(params);
}

@end
