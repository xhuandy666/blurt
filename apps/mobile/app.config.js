module.exports = ({ config }) => {
  const tag = process.env.VOICEMATE_RELEASE_TAG;
  if (!tag) return config;
  const match = /^v(0|[1-9]\d?)\.(0|[1-9]\d?)\.(0|[1-9]\d?)(?:-rc\.([1-9]\d{0,2}))?$/.exec(tag);
  if (!match || Number(match[4]) >= 999) throw Error('Expected vMAJOR.MINOR.PATCH or -rc.1 through -rc.998');
  const [, major, minor, patch, candidate] = match;
  const build = ((Number(major) * 100 + Number(minor)) * 100 + Number(patch)) * 1000 + Number(candidate || 999);
  return {
    ...config,
    version: [major, minor, patch].join('.'),
    android: { ...config.android, versionCode: build },
    ios: { ...config.ios, buildNumber: String(build) },
  };
};
