import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

export const REAL_OPERATORS_KEY = '@sad_real_operators';
const LOGS_KEY = '@sad_security_logs_v1';

function getBackupUri() {
  if (!FileSystem.documentDirectory) return null;
  return `${FileSystem.documentDirectory}sad_operators_backup.json`;
}

/**
 * Copies a temporary camera capture URI into permanent FileSystem.documentDirectory
 * as `sad_op_<timestamp>.jpg` so the file never expires.
 */
export async function copyCaptureToPermanentFile(tempUri) {
  if (!tempUri) {
    throw new Error('Camera returned an empty photo URI.');
  }
  if (!FileSystem.documentDirectory) {
    return tempUri;
  }
  const destUri = `${FileSystem.documentDirectory}sad_op_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`;
  await FileSystem.copyAsync({
    from: tempUri,
    to: destUri,
  });
  return destUri;
}

export async function readPhotoUriAsDataUrl(uri) {
  if (!uri) return '';
  if (uri.startsWith('data:image/')) return uri;
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists) return '';
    // Skip encoding oversized files over 450KB to avoid WebSocket bloat
    if (typeof info.size === 'number' && info.size > 450000) {
      const sliceLen = Math.min(24000, info.size);
      const b64 = await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
        position: 0,
        length: sliceLen,
      });
      return b64 ? `data:image/jpeg;base64,${b64}` : '';
    }
    const b64 = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
    return b64 ? `data:image/jpeg;base64,${b64}` : '';
  } catch (_e) {
    return '';
  }
}

async function readBackupOperators() {
  const backupUri = getBackupUri();
  if (!backupUri) return [];
  try {
    const info = await FileSystem.getInfoAsync(backupUri);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(backupUri, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_e) {
    return [];
  }
}

async function writeBackupOperators(users) {
  const backupUri = getBackupUri();
  if (!backupUri) return;
  try {
    await FileSystem.writeAsStringAsync(backupUri, JSON.stringify(users), {
      encoding: FileSystem.EncodingType.UTF8,
    });
  } catch (_e) {}
}

/**
 * Loads enrolled real operators from @sad_real_operators in AsyncStorage,
 * automatically restoring from ${FileSystem.documentDirectory}sad_operators_backup.json
 * if AsyncStorage is empty or cleared across updates.
 */
export async function loadEnrolledUsers() {
  try {
    const raw = await AsyncStorage.getItem(REAL_OPERATORS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch (_err) {}

  const backup = await readBackupOperators();
  if (backup.length > 0) {
    try {
      await AsyncStorage.setItem(REAL_OPERATORS_KEY, JSON.stringify(backup));
    } catch (_e) {}
    return backup;
  }
  return [];
}

export async function saveEnrolledUsers(users) {
  const safeList = Array.isArray(users) ? users : [];
  await AsyncStorage.setItem(REAL_OPERATORS_KEY, JSON.stringify(safeList));
  await writeBackupOperators(safeList);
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
      victim.faceRightPhoto,
      victim.faceLeftPhoto,
      victim.handRightPhoto,
      victim.handLeftPhoto,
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
