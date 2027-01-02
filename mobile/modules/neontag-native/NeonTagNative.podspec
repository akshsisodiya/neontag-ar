require 'fileutils'
require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

# The pose models and the person detector are downloaded by the web app's `npm run assets` and are git-ignored. CocoaPods only takes files below
# the pod, so they are copied here (ios/models is git-ignored too).
models = %w[pose_landmarker_lite.task pose_landmarker_full.task efficientdet_lite0_int8_v1.tflite].map { |f| File.join(__dir__, '../../../client/public/models', f) }
raise 'Pose model missing: run `npm install` (or `npm run assets`) in the repository root first.' unless File.exist?(models.first)
# The app works without the person detector, but finds fewer people; scripts/testflight/verify.mjs refuses such a build.
warn '[NeonTagNative] The person detector is missing: run `npm run assets` in the repository root.' unless File.exist?(models.last)
FileUtils.mkdir_p(File.join(__dir__, 'ios/models'))
FileUtils.cp(models.select { |f| File.exist?(f) }, File.join(__dir__, 'ios/models'))

Pod::Spec.new do |s|
  s.name = 'NeonTagNative'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = package['homepage']
  s.license = { :type => package['license'] }
  s.author = package['author']
  s.source = { :path => '.' }
  s.platforms = { :ios => min_ios_version_supported }
  s.swift_version = '5.0'

  # ios/Logic holds the files without camera and MediaPipe; Package.swift tests them (ios/Tests is not part of the app).
  s.source_files = 'ios/*.{h,mm,swift}', 'ios/Logic/*.swift', 'cpp/*.{h,cpp}'
  # Swift sees these C headers through the pod's module. The others are Objective-C++ and must stay out of it.
  s.public_header_files = 'cpp/neontag_frame.h', 'cpp/neontag_finder.h'
  s.private_header_files = 'ios/*.h', 'cpp/neontag_finder_rules.h'
  # Bundle "NeonTagModels" with pose_landmarker_{lite,full}.task and the person detector, bundle "NeonTagNotices" with the licence texts of the drawing library,
  # bundle "NeonTagSounds" with the sounds that scripts/render-sounds.mjs makes.
  s.resource_bundles = { 'NeonTagModels' => ['ios/models/*.{task,tflite}'], 'NeonTagNotices' => ['notices/*.txt'],
                         'NeonTagSounds' => ['media/sounds/*.wav'] }
  s.frameworks = 'Accelerate', 'AVFoundation', 'CoreMedia', 'CoreMotion', 'CoreVideo', 'QuartzCore', 'UIKit'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    # The descriptor must round like JavaScript does (cpp/neontag_frame.cpp).
    'OTHER_CPLUSPLUSFLAGS' => '$(inherited) -ffp-contract=off',
  }

  # The newest release on CocoaPods; the .task model files are the same as on the web and Android.
  s.dependency 'MediaPipeTasksVision', '1.0.1'
  install_modules_dependencies(s)
end
