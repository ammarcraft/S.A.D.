const { withAndroidManifest } = require('@expo/config-plugins');

/**
 * Expo Config Plugin scaffolding system-wide Android overlay permissions
 * (SYSTEM_ALERT_WINDOW + FOREGROUND_SERVICE) and EclipseOverlayService
 * for standalone EAS / .apk builds while remaining Expo Go compatible.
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
    const androidManifest = modConfig.modResults;
    const manifest = androidManifest.manifest;

    ensurePermission(manifest, 'android.permission.SYSTEM_ALERT_WINDOW');
    ensurePermission(manifest, 'android.permission.FOREGROUND_SERVICE');

    const application = manifest.application?.[0];
    if (application) {
      if (!Array.isArray(application.service)) {
        application.service = [];
      }
      const serviceName = '.EclipseOverlayService';
      const hasService = application.service.some(
        (svc) => svc?.$?.['android:name'] === serviceName
      );
      if (!hasService) {
        application.service.push({
          $: {
            'android:name': serviceName,
            'android:enabled': 'true',
            'android:exported': 'false',
            'android:foregroundServiceType': 'specialUse',
          },
        });
      }
    }

    return modConfig;
  });
};
