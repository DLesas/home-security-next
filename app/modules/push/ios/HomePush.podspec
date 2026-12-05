Pod::Spec.new do |s|
  s.name = 'HomePush'
  s.version = '0.1.0'
  s.summary = 'The app bridge for sealed home notifications'
  s.license = { :type => 'Proprietary' }
  s.author = 'hsn'
  s.homepage = 'https://invalid.invalid'
  s.source = { :git => '' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'Expo'
  s.dependency 'ExpoNotifications'
  s.source_files = 'App/*.swift', 'Shared/*.swift'
end
