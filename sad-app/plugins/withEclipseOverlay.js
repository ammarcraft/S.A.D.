const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Expo Config Plugin ensuring system-wide Android overlay permissions
 * (SYSTEM_ALERT_WINDOW + FOREGROUND_SERVICE) are declared cleanly in
 * AndroidManifest.xml without broken service stubs or legacy AGP errors.
 */
function ensurePermission(manifest, permissionName) {
  if (!Array.isArray(manifest['uses-permission'])) {
    manifest['uses-permission'] = [];
  }
  const exists = manifest['uses-permission'].some(
    (item) => item?.$?.['android:name'] === permissionName
  );
  if (!exists) {
    manifest['uses-permission'].push({
      $: { 'android:name': permissionName },
    });
  }
}

module.exports = function withEclipseOverlay(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    ensurePermission(manifest, 'android.permission.SYSTEM_ALERT_WINDOW');
    ensurePermission(manifest, 'android.permission.FOREGROUND_SERVICE');
    return modConfig;
  });
};
