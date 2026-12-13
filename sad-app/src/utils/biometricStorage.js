import AsyncStorage from '@react-native-async-storage/async-storage';

const USERS_KEY = '@sad_enrolled_users_v1';
const LOGS_KEY = '@sad_security_logs_v1';

export async function loadEnrolledUsers() {
  try {
    const raw = await AsyncStorage.getItem(USERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    return [];
  }
}

export async function saveEnrolledUsers(users) {
  await AsyncStorage.setItem(USERS_KEY, JSON.stringify(users));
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
  const next = existing.filter((u) => u.id !== userId);
  await saveEnrolledUsers(next);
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
