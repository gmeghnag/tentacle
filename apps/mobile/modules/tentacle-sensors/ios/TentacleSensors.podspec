Pod::Spec.new do |s|
  s.name           = 'TentacleSensors'
  s.version        = '1.0.0'
  s.summary        = 'Bluetooth heart-rate sensors for the tentacle iPhone app'
  s.description    = 'One CBCentralManager (state restoration when the bundle declares bluetooth-central), the standard Heart Rate Service driver, and a bounded native buffer.'
  s.author         = 'tentacle'
  s.homepage       = 'https://github.com/tentacle'
  s.license        = 'Apache-2.0'
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'CoreBluetooth', 'UIKit'
  s.source_files = '**/*.{h,m,swift}'
end
