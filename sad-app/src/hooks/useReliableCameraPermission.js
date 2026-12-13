import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import { Camera, useCameraPermissions } from 'expo-camera';

/**
 * Reliable OS-synced Camera Permission hook.
 * Avoids stale cached useCameraPermissions() state by verifying BOTH:
 * - Camera.getCameraPermissionsAsync()
 * - PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA)
 * on mount and whenever AppState returns to 'active'.
 */
export function useReliableCameraPermission({ autoRequestWhen = false } = {}) {
  const [permission, requestExpoPermission] = useCameraPermissions();
  const [osGranted, setOsGranted] = useState(false);
  const autoRequestedRef = useRef(false);

  const syncCameraPermission = useCallback(async () => {
    let granted = false;
    try {
      const expoRes = await Camera.getCameraPermissionsAsync();
      if (expoRes?.granted) granted = true;
    } catch (_e) {}

    if (!granted && Platform.OS === 'android') {
      try {
        const androidOk = await PermissionsAndroid.check(
          PermissionsAndroid.PERMISSIONS.CAMERA
        );
        if (androidOk) granted = true;
      } catch (_e2) {}
    }

    setOsGranted(granted);
    return granted;
  }, []);

  // Verify real OS permission on mount and every time AppState returns to 'active'
  useEffect(() => {
    syncCameraPermission();
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        syncCameraPermission();
      }
    });
    return () => sub.remove();
  }, [syncCameraPermission]);

  const hasCameraPermission = Boolean(permission?.granted || osGranted);

  // Auto-request once when authorized (e.g. PHONE ACCESS is ON) and not yet granted
  useEffect(() => {
    if (!autoRequestWhen || hasCameraPermission || autoRequestedRef.current) return;
    autoRequestedRef.current = true;
    (async () => {
      const alreadyOk = await syncCameraPermission();
      if (!alreadyOk) {
        try {
          const res = await requestExpoPermission();
          if (res?.granted) setOsGranted(true);
        } catch (_e) {}
      }
    })();
  }, [autoRequestWhen, hasCameraPermission, syncCameraPermission, requestExpoPermission]);

  const requestOrOpenSettings = useCallback(async () => {
    try {
      const res = await requestExpoPermission();
      if (res?.granted) {
        setOsGranted(true);
        return true;
      }
      const verified = await syncCameraPermission();
      if (verified) return true;

      await Linking.openSettings();
      return false;
    } catch (err) {
      await Linking.openSettings().catch(() => {});
      throw err;
    }
  }, [requestExpoPermission, syncCameraPermission]);

  return {
    permission,
    hasCameraPermission,
    syncCameraPermission,
    requestPermission: requestExpoPermission,
    requestOrOpenSettings,
  };
}
