#import "RCTNeonTagHaptics.h"

#import <UIKit/UIKit.h>

/** Short vibrations during the match: one tap per "on" time of the pattern. */
@implementation RCTNeonTagHaptics {
  // Main thread only.
  NSUInteger _run;
  UIImpactFeedbackGenerator *_light;
  UIImpactFeedbackGenerator *_medium;
  UIImpactFeedbackGenerator *_heavy;
}

+ (NSString *)moduleName
{
  return @"NeonTagHaptics";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (void)vibrate:(NSArray *)pattern
{
  NSArray *times = [pattern copy];
  dispatch_async(dispatch_get_main_queue(), ^{
    [self play:times];
  });
}

- (void)play:(NSArray *)times
{
  // The taps of an older pattern that are still to come see another number and do nothing.
  const NSUInteger run = ++_run;
  double at = 0;
  for (NSUInteger i = 0; i < times.count; i++) {
    const double ms = MIN(MAX([times[i] doubleValue], 0), 1000);
    if (i % 2 == 0 && ms > 0) {
      if (at <= 0) {
        [self tap:ms];
      } else {
        __weak RCTNeonTagHaptics *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(at * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
          RCTNeonTagHaptics *me = weakSelf;
          if (me != nil && me->_run == run) {
            [me tap:ms];
          }
        });
      }
    }
    at += ms;
  }
}

- (void)tap:(double)ms
{
  if (_light == nil) {
    _light = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleLight];
    _medium = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleMedium];
    _heavy = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleHeavy];
  }
  UIImpactFeedbackGenerator *generator = ms < 20 ? _light : ms < 60 ? _medium : _heavy;
  [generator impactOccurred];
  // Ready for the next one without delay.
  [generator prepare];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagHapticsSpecJSI>(params);
}

@end
