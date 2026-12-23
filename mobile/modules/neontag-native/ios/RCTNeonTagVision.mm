#import "RCTNeonTagVision.h"

#if __has_include(<NeonTagNative/NeonTagNative-Swift.h>)
#import <NeonTagNative/NeonTagNative-Swift.h>
#else
#import "NeonTagNative-Swift.h"
#endif

@interface RCTNeonTagVision () <NTVisionEvents>
@end

@implementation RCTNeonTagVision {
  NTVisionController *_controller;
}

+ (NSString *)moduleName
{
  return @"NeonTagVision";
}

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (instancetype)init
{
  if (self = [super init]) {
    _controller = NTVisionController.shared;
    // After a reload the module of the old runtime may not have shut down yet.
    [_controller shutdown];
    _controller.events = self;
  }
  return self;
}

- (void)invalidate
{
  // After a reload the new module may have registered already: only the current owner shuts down.
  if (_controller.events == self) {
    [_controller shutdown];
  }
}

- (NSNumber *)nowMs
{
  return @([_controller nowMs]);
}

- (NSString *)getCameraPermission
{
  return [_controller cameraPermission];
}

- (void)requestCameraPermission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [_controller requestCameraPermissionWithDone:^(NSString *result) {
    resolve(result);
  }];
}

- (void)startCamera:(NSString *)facing resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [_controller startCameraWithFacing:facing
                                done:^(NTCameraInfo *info, NSString *code, NSString *message) {
                                  if (info) {
                                    resolve(@{@"facing" : info.facing, @"width" : @(info.width), @"height" : @(info.height)});
                                  } else {
                                    reject(code ?: @"unknown", message ?: @"The camera could not start.", nil);
                                  }
                                }];
}

- (void)stopCamera
{
  [_controller stopCamera];
}

- (void)loadDetector:(JS::NativeNeonTagVision::DetectorOptions &)options
             resolve:(RCTPromiseResolveBlock)resolve
              reject:(RCTPromiseRejectBlock)reject
{
  NSString *model = [options.model() isEqualToString:@"full"] ? @"full" : @"lite";
  [_controller loadDetectorWithModel:model
                            maxPoses:MIN(MAX((NSInteger)options.maxPoses(), 1), 8)
                       detectMaxSize:MIN(MAX((NSInteger)options.detectMaxSize(), 128), 1920)
                            delegate:options.delegate()
                                done:^(NSString *delegate, NSString *code, NSString *message) {
                                  if (delegate) {
                                    resolve(@{@"delegate" : delegate, @"model" : model});
                                  } else {
                                    reject(code ?: @"detector_failed", message ?: @"Pose detection could not start.", nil);
                                  }
                                }];
}

- (void)releaseDetector
{
  [_controller releaseDetector];
}

- (void)startDetection:(NSInteger)generation
{
  [_controller startDetectionWithGeneration:generation];
}

- (void)stopDetection
{
  [_controller stopDetection];
}

- (void)setCrop:(double)x y:(double)y w:(double)w h:(double)h
{
  [_controller setCropWithX:x y:y w:w h:h];
}

// JS thread. The bytes of `target` are only valid during this call, which is why the frame is copied here.
- (NSNumber *)readFrame:(RCTArrayBuffer *)target
{
  void *bytes = target.mutableBytes;
  return bytes ? @([_controller readFrameInto:bytes capacity:(NSInteger)target.length]) : @0;
}

// ---- NTVisionEvents: any thread ----

- (void)frameReady
{
  [self emitOnFrameReady];
}

- (void)detectorErrorWithCode:(NSString *)code message:(NSString *)message
{
  [self emitOnDetectorError:@{@"code" : code, @"message" : message}];
}

- (void)cameraStateChanged:(NSString *)state code:(NSString *)code message:(NSString *)message
{
  [self emitOnCameraState:@{@"state" : state, @"code" : code, @"message" : message}];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeNeonTagVisionSpecJSI>(params);
}

@end
