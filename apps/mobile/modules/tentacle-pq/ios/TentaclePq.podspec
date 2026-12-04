Pod::Spec.new do |s|
  s.name           = 'TentaclePq'
  s.version        = '1.0.0'
  s.summary        = 'ML-KEM-768 and ML-DSA-65 on CryptoKit for the tentacle iPhone app'
  s.description    = 'CryptoKit post-quantum primitives (iOS 26+), with a Secure Enclave ML-DSA-65 key where available.'
  s.author         = 'tentacle'
  s.homepage       = 'https://github.com/tentacle'
  s.license        = 'Apache-2.0'
  # The app's floor (owner D3, docs/feat/pq-ios-cryptokit.md): iOS 18 stays
  # supported. The CryptoKit APIs are iOS 26+ and gated with `@available` /
  # `#available` inside; below 26 the app selects noble and never calls them.
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'CryptoKit'
  s.source_files = '**/*.{h,m,swift}'
end
