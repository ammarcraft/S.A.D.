import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

export const REAL_OPERATORS_KEY = '@sad_real_operators';
const LOGS_KEY = '@sad_security_logs_v1';
const BIOMETRIC_DIR_NAME = 'sad_biometrics';

async function getBiometricDir() {
  const base = FileSystem.documentDirectory;
  if (!base) return null;
  const dir = `${base}${BIOMETRIC_DIR_NAME}/`;
  try {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
  } catch (_e) {
    try {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    } catch (_e2) {}
  }
  return dir;
}

/**
 * Persists a captured camera JPEG base64 snapshot into FileSystem.documentDirectory/sad_biometrics/
 * and returns the local file:// URI cleanly.
 */
export async function saveBiometricPhotoFile(userId, tag, base64Input) {
  if (!base64Input) return '';
  const cleanBase64 = String(base64Input).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!cleanBase64) return '';

  try {
    const dir = await getBiometricDir();
    if (!dir) return `data:image/jpeg;base64,${cleanBase64}`;
    const safeUid = String(userId || 'op').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeTag = String(tag || 'cap').replace(/[^a-zA-Z0-9_-]/g, '_');
    const targetUri = `${dir}${safeUid}_${safeTag}_${Date.now()}.jpg`;
    await FileSystem.writeAsStringAsync(targetUri, cleanBase64, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return targetUri;
  } catch (_e) {
    return '';
  }
}

export async function readPhotoUriAsDataUrl(uri) {
  if (!uri) return '';
  if (uri.startsWith('data:image/')) return uri;
  try {
    const b64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return b64 ? `data:image/jpeg;base64,${b64}` : '';
  } catch (_e) {
    return '';
  }
}

export async function loadEnrolledUsers() {
  try {
    const raw = await AsyncStorage.getItem(REAL_OPERATORS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    return [];
  }
}

export async function saveEnrolledUsers(users) {
  await AsyncStorage.setItem(REAL_OPERATORS_KEY, JSON.stringify(users));
}

export async function upsertEnrolledUser(user) {
  const existing = await loadEnrolledUsers();
  const idx = existing.findIndex((u) => u.id === user.id);
  const next =
    idx >= 0
      ? existing.map((u, i) => (i === idx ? user : u))
      : [...existing, user];
  await saveEnrolledUsers(next);
  return next;
}

export async function deleteEnrolledUser(userId) {
  const existing = await loadEnrolledUsers();
  const victim = existing.find((u) => u.id === userId);
  const next = existing.filter((u) => u.id !== userId);
  await saveEnrolledUsers(next);

  if (victim) {
    const uris = [
      victim.avatarPhoto,
      victim.faceBarePhoto,
      victim.faceGlassesPhoto,
      victim.leftIndexPhoto,
      victim.rightIndexPhoto,
    ];
    for (const uri of uris) {
      if (uri && uri.startsWith('file://')) {
        FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
      }
    }
  }
  return next;
}

export async function loadSecurityLogs() {
  try {
    const raw = await AsyncStorage.getItem(LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    return [];
  }
}

export async function appendSecurityLog(entry) {
  const existing = await loadSecurityLogs();
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type: entry.type || 'EVENT',
    userName: entry.userName || 'SYSTEM',
    detail: entry.detail || '',
    timestamp: new Date().toISOString(),
  };
  const next = [record, ...existing].slice(0, 120);
  await AsyncStorage.setItem(LOGS_KEY, JSON.stringify(next));
  return next;
}

export async function clearSecurityLogs() {
  await AsyncStorage.setItem(LOGS_KEY, JSON.stringify([]));
  return [];
}
