Pod::Spec.new do |s|
  s.name = 'VoiceAudio'
  s.version = '0.1.0'
  s.summary = 'VoiceMate duplex PCM call audio'
  s.author = 'VoiceMate'
  s.homepage = 'https://github.com/xhuandy666/blurt'
  s.source = { :path => '.' }
  s.platform = :ios, '15.1'
  s.source_files = '*.swift'
  s.dependency 'ExpoModulesCore'
  s.static_framework = true
  s.swift_version = '5.9'
end
