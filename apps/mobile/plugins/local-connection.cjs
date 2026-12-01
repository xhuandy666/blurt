const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');
module.exports = (config) => {
  withAndroidManifest(config, (mod) => {
    mod.modResults.manifest.application[0].$['android:networkSecurityConfig'] = '@xml/voicemate_network';
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const root = mod.modRequest.platformProjectRoot;
      const dir = path.join(root, 'app/src/main/res/xml');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, 'voicemate_network.xml'),
        `<network-security-config>
  <base-config cleartextTrafficPermitted="false"/>
  <domain-config cleartextTrafficPermitted="true"><domain includeSubdomains="false">localhost</domain><domain includeSubdomains="false">127.0.0.1</domain></domain-config>
</network-security-config>`,
      );
      // SDK 55's RN Gradle plugin still requests Foojay 0.5, which needs Gradle 8's vendor constants.
      const wrapper = path.join(root, 'gradle/wrapper/gradle-wrapper.properties');
      const original = await fs.readFile(wrapper, 'utf8');
      await fs.writeFile(wrapper, original.replace('gradle-9.0.0-bin.zip', 'gradle-8.14.3-bin.zip'));
      return mod;
    },
  ]);
};
