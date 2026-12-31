#import "RCTNeonTagEdges.h"

/**
 * Only the app's root view controller can hold back the system's edge gestures. It belongs to the app and not to this pod, so it is told by
 * a notification (RootViewController in SceneDelegate.swift; the name is written there again).
 */
static NSString *const PlayEdgesNotification = @"NeonTagPlayEdges";

@implementation RCTNeonTagEdges

+ (NSString *)moduleName
{
  return @"NeonTagEdges";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (void)protect:(NSArray *)places
{
  [self tell:places.count > 0];
}

- (void)invalidate
{
  [self tell:NO];
}

- (void)tell:(BOOL)playing
{
  dispatch_async(dispatch_get_main_queue(), ^{
    [NSNotificationCenter.defaultCenter postNotificationName:PlayEdgesNotification object:@(playing)];
  });
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagEdgesSpecJSI>(params);
}

@end
