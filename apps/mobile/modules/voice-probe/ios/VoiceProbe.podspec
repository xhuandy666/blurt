Pod::Spec.new do |s|
  s.name = 'VoiceProbe'
  s.version = '0.1.0'
  s.summary = 'VoiceMate duplex audio probe'
  s.author = 'VoiceMate'
  s.homepage = 'https://localhost/voicemate'
  s.source = { :path => '.' }
  s.platform = :ios, '15.1'
  s.source_files = '*.swift'
  s.dependency 'ExpoModulesCore'
  s.static_framework = true
  s.swift_version = '5.9'
end
