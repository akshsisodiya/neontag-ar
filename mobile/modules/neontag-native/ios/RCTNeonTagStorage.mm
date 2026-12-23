#import "RCTNeonTagStorage.h"

/** Synchronous key-value store in the app's own UserDefaults suite. */
@implementation RCTNeonTagStorage {
  NSUserDefaults *_defaults;
}

+ (NSString *)moduleName
{
  return @"NeonTagStorage";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if (self = [super init]) {
    _defaults = [[NSUserDefaults alloc] initWithSuiteName:@"neontag"];
  }
  return self;
}

- (NSString *_Nullable)getItem:(NSString *)key
{
  return [_defaults stringForKey:key];
}

- (NSNumber *)setItem:(NSString *)key value:(NSString *)value
{
  [_defaults setObject:value forKey:key];
  return @YES;
}

- (NSNumber *)removeItem:(NSString *)key
{
  [_defaults removeObjectForKey:key];
  return @YES;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagStorageSpecJSI>(params);
}

@end
