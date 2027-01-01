#import "RCTNeonTagSignIn.h"

#if __has_include(<NeonTagNative/NeonTagNative-Swift.h>)
#import <NeonTagNative/NeonTagNative-Swift.h>
#else
#import "NeonTagNative-Swift.h"
#endif

@implementation RCTNeonTagSignIn

+ (NSString *)moduleName
{
  return @"NeonTagSignIn";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (void)invalidate
{
  [NTSignInController.shared cancel];
}

- (NSString *)randomKey
{
  return [NTSignInController.shared randomKey];
}

- (NSString *)challengeOf:(NSString *)verifier
{
  return [NTSignInController.shared challengeOf:verifier];
}

- (void)open:(NSString *)url scheme:(NSString *)scheme resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [NTSignInController.shared open:url
                           scheme:scheme
                             done:^(NSString *_Nullable callback, NSString *_Nullable problem) {
                               if (problem) {
                                 reject(@"sign_in", problem, nil);
                               } else {
                                 resolve(callback);
                               }
                             }];
}

- (NSString *_Nullable)getSecret:(NSString *)key
{
  return [NTSignInController.shared secret:key];
}

- (NSNumber *)setSecret:(NSString *)key value:(NSString *)value
{
  return @([NTSignInController.shared setSecret:key value:value]);
}

- (NSNumber *)removeSecret:(NSString *)key
{
  return @([NTSignInController.shared removeSecret:key]);
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagSignInSpecJSI>(params);
}

@end
