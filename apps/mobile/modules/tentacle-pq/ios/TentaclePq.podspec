# aws-lc is built from the pin by `bun scripts/awslc-ios.ts` into the gitignored
# `vendor/` (docs/feat/pq-ios-awslc.md). Without it there is no iOS 18–25
# backend, so `pod install` refuses instead of building an app without aws-lc.
unless File.exist?(File.join(__dir__, 'vendor', 'TentacleAwsLc.xcframework', 'Info.plist'))
  raise 'TentacleAwsLc.xcframework missing — run: bun scripts/awslc-ios.ts'
end

Pod::Spec.new do |s|
  s.name           = 'TentaclePq'
  s.version        = '1.0.0'
  s.summary        = 'ML-KEM-768 and ML-DSA-65 for the tentacle iPhone app: CryptoKit (iOS 26+) and aws-lc (iOS 18-25)'
  s.description    = 'Post-quantum primitives on CryptoKit (iOS 26+, with a Secure Enclave ML-DSA-65 key where available) and on aws-lc compiled into the app (iOS 18-25).'
  s.author         = 'tentacle'
  s.homepage       = 'https://github.com/tentacle'
  s.license        = 'Apache-2.0'
  # The app's floor (owner D3): iOS 18 stays supported. The CryptoKit APIs are
  # iOS 26+ and gated with `@available` / `#available` inside; below 26 the app
  # selects aws-lc (docs/feat/pq-ios-awslc.md).
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'CryptoKit'
  # Only the module's own folders: the xcframework's headers under `vendor/` are
  # its module's, never the pod's sources. (Not `exclude_files = 'vendor/**'`:
  # CocoaPods applies that to `vendored_frameworks` too and drops aws-lc.)
  s.source_files = ['*.{h,m,swift}', 'PqCore/**/*.{h,m,swift}']
  s.vendored_frameworks = 'vendor/TentacleAwsLc.xcframework'
  # aws-lc's licence, bundled into the app (O7).
  s.resources = 'THIRD-PARTY-NOTICES.txt'
end
