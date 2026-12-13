import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppRegistry,
  DeviceEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Contacts from 'expo-contacts';

const COMMS_QUEUE_KEY = '@sad_comms_offline_queue_v1';
const TARGET_PACKAGES = {
  'com.whatsapp': 'whatsapp',
  'com.google.android.gm': 'gmail',
  'com.google.android.apps.messaging': 'messages',
};

let activeWsSender = null;
let headlessRegistered = false;
let lastNotiFingerprint = { key: '', ts: 0 };

function formatDurationMMSS(ms) {
  const totalSec = Math.max(0, Math.round((ms || 0) / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}m ${ss}s`;
}

function normalizePhoneDigits(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

async function enqueueCommsPayload(payload) {
  try {
    const raw = await AsyncStorage.getItem(COMMS_QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const next = [...(Array.isArray(list) ? list : []), payload].slice(-150);
    await AsyncStorage.setItem(COMMS_QUEUE_KEY, JSON.stringify(next));
  } catch (_e) {}
}

async function dispatchOrQueue(payload) {
  if (payload && payload.action === 'NOTI_EVENT') {
    DeviceEventEmitter.emit('SAD_COMMS_ALERT', {
      id: `noti_${Date.now()}`,
      kind: 'NOTI',
      title: `${String(payload.app || 'MSG').toUpperCase()} • ${payload.sender || 'Alert'}`,
      body: payload.body || payload.title || 'New incoming message',
    });
  } else if (payload && payload.action === 'CALL_EVENT') {
    DeviceEventEmitter.emit('SAD_COMMS_ALERT', {
      id: `call_${Date.now()}`,
      kind: 'CALL',
      title: `CALL • ${payload.savedName || 'Unknown'}`,
      body: `${payload.registeredName || ''} (${payload.duration || '00m 00s'})`.trim(),
    });
  }

  if (activeWsSender) {
    try {
      const ok = activeWsSender(payload);
      if (ok) return true;
    } catch (_e) {}
  }
  await enqueueCommsPayload(payload);
  DeviceEventEmitter.emit('SAD_COMMS_QUEUED');
  return false;
}

function parseNotificationPayload(rawNotification) {
  if (!rawNotification) return null;
  let obj = rawNotification;
  if (typeof rawNotification === 'string') {
    try {
      obj = JSON.parse(rawNotification);
    } catch (_e) {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;

  const pkg = String(obj.app || obj.packageName || '').toLowerCase();
  const appKey = TARGET_PACKAGES[pkg];
  if (!appKey) return null;

  const grouped = Array.isArray(obj.groupedMessages) ? obj.groupedMessages : [];
  const lastGrouped = grouped.length > 0 ? grouped[grouped.length - 1] : null;

  const title = String(obj.title || obj.titleBig || lastGrouped?.title || '').trim();
  const rawBody = String(
    obj.bigText || obj.text || lastGrouped?.text || obj.summaryText || ''
  ).trim();
  const subText = String(obj.subText || '').trim();

  // Extract email or phone/ID
  const combined = `${subText} ${title} ${rawBody}`;
  const emailMatch = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const emailOrId = emailMatch ? emailMatch[0] : subText || title;
  const sender = title || subText || (appKey === 'gmail' ? emailOrId : 'Unknown');
  const compartmentKey = appKey === 'gmail' ? emailOrId || sender : sender || emailOrId;

  const isDeleted =
    obj.isRemoved === true ||
    obj.removed === true ||
    /this message was deleted|message was deleted|deleted this message/i.test(rawBody);

  // Deduplicate rapid summary re-posts within 1500ms
  const fpKey = `${appKey}|${compartmentKey}|${title}|${rawBody}|${isDeleted ? 'DEL' : 'MSG'}`;
  const now = Date.now();
  if (lastNotiFingerprint.key === fpKey && now - lastNotiFingerprint.ts < 1500) {
    return null;
  }
  lastNotiFingerprint = { key: fpKey, ts: now };

  if (isDeleted) {
    return {
      action: 'NOTI_DELETED_ON_PHONE',
      app: appKey,
      sender: compartmentKey,
    };
  }

  return {
    action: 'NOTI_EVENT',
    app: appKey,
    sender,
    emailOrId,
    title: title || sender,
    body: rawBody,
  };
}

/**
 * Registers the Android HeadlessJS notification listener task safely.
 * No-ops gracefully in Expo Go where native RNAndroidNotificationListener is absent.
 */
export function registerCommsHeadlessTask() {
  if (headlessRegistered || Platform.OS !== 'android') return;
  if (!NativeModules.RNAndroidNotificationListener) return;

  try {
    const mod = require('react-native-android-notification-listener');
    const taskName =
      mod.RNAndroidNotificationListenerHeadlessJsName ||
      'RNAndroidNotificationListenerHeadlessJs';

    AppRegistry.registerHeadlessTask(taskName, () => async ({ notification }) => {
      const payload = parseNotificationPayload(notification);
      if (payload) {
        await dispatchOrQueue(payload);
      }
    });
    headlessRegistered = true;
  } catch (_e) {}
}

/**
 * Bridges real Android Notifications (WhatsApp, Gmail, Google Messages + Anti-Delete),
 * Call Detection + Contacts Resolution + Two-Sided Transcripts to the PC WebSocket.
 * Automatically queues events in AsyncStorage if disconnected and flushes on reconnect.
 */
export function useRealCommsBridge({ isConnected, sendAction }) {
  const [latestCommsAlert, setLatestCommsAlert] = useState(null);
  const sendActionRef = useRef(sendAction);
  sendActionRef.current = sendAction;

  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  const contactsMapRef = useRef(new Map()); // last10Digits -> savedName
  const callSessionRef = useRef({
    active: false,
    connectedAt: null,
    startedAt: null,
    phoneNumber: '',
    savedName: 'Unknown',
    turns: [],
  });
  const flushingRef = useRef(false);

  // Keep module-level HeadlessJS sender synced to live WebSocket
  useEffect(() => {
    activeWsSender = isConnected ? sendAction : null;
    return () => {
      activeWsSender = null;
    };
  }, [isConnected, sendAction]);

  const flushOfflineQueue = useCallback(async () => {
    if (flushingRef.current || !isConnectedRef.current || !sendActionRef.current) return;
    flushingRef.current = true;
    try {
      const raw = await AsyncStorage.getItem(COMMS_QUEUE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list) || list.length === 0) return;

      const remaining = [];
      let failed = false;
      for (let i = 0; i < list.length; i++) {
        if (failed) {
          remaining.push(list[i]);
          continue;
        }
        const ok = sendActionRef.current(list[i]);
        if (!ok) {
          failed = true;
          remaining.push(list[i]);
        }
      }
      await AsyncStorage.setItem(COMMS_QUEUE_KEY, JSON.stringify(remaining));
    } catch (_e) {
    } finally {
      flushingRef.current = false;
    }
  }, []);

  // Flush queued notifications & calls as soon as PC WebSocket connects
  useEffect(() => {
    if (isConnected) {
      flushOfflineQueue();
    }
  }, [isConnected, flushOfflineQueue]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SAD_COMMS_QUEUED', () => {
      if (isConnectedRef.current) {
        flushOfflineQueue();
      }
    });
    const alertSub = DeviceEventEmitter.addListener('SAD_COMMS_ALERT', (alertObj) => {
      if (alertObj) setLatestCommsAlert(alertObj);
    });
    return () => {
      sub.remove();
      alertSub.remove();
    };
  }, [flushOfflineQueue]);

  // Load saved Android contacts via Expo SDK 58 Contact.getAllDetails API
  const refreshContactsIndex = useCallback(async () => {
    try {
      const perm = await Contacts.requestPermissionsAsync();
      if (!perm?.granted) return;

      if (Contacts.Contact && typeof Contacts.Contact.getAllDetails === 'function') {
        const fields = [
          Contacts.ContactField.FULL_NAME,
          Contacts.ContactField.GIVEN_NAME,
          Contacts.ContactField.FAMILY_NAME,
          Contacts.ContactField.PHONES,
        ];
        const details = await Contacts.Contact.getAllDetails(fields, { limit: 1000 });
        const map = new Map();
        for (const c of details || []) {
          const displayName =
            c.fullName ||
            [c.givenName, c.familyName].filter(Boolean).join(' ').trim();
          if (!displayName || !Array.isArray(c.phones)) continue;
          for (const p of c.phones) {
            const norm = normalizePhoneDigits(p.number);
            if (norm.length >= 7) {
              map.set(norm, displayName);
            }
          }
        }
        contactsMapRef.current = map;
      }
    } catch (_e) {}
  }, []);

  const resolveSavedName = useCallback((phoneNumber) => {
    const norm = normalizePhoneDigits(phoneNumber);
    if (norm && contactsMapRef.current.has(norm)) {
      return contactsMapRef.current.get(norm);
    }
    return phoneNumber ? String(phoneNumber) : 'Unknown';
  }, []);

  // Record a speech turn during an active call ('Ammar' or caller name)
  const recordCallSpeechTurn = useCallback((speaker, text) => {
    const clean = String(text || '').trim();
    if (!clean || !callSessionRef.current.active) return;
    const turns = callSessionRef.current.turns;
    const label = speaker === 'Ammar' ? 'Ammar' : callSessionRef.current.savedName || 'Caller';
    const last = turns[turns.length - 1];
    if (last && last.speaker === label && last.text === clean) return;
    turns.push({ speaker: label, text: clean });
  }, []);

  // Request Android Notification Listener & Call/Contacts permissions + attach native listeners safely
  useEffect(() => {
    registerCommsHeadlessTask();
    refreshContactsIndex();

    if (Platform.OS !== 'android') return;

    let callDetector = null;
    let mounted = true;

    (async () => {
      // 1. Android Notification Listener permission check (standalone APK)
      if (NativeModules.RNAndroidNotificationListener) {
        try {
          const mod = require('react-native-android-notification-listener');
          const listener = mod.default || mod;
          if (listener && typeof listener.getPermissionStatus === 'function') {
            const status = await listener.getPermissionStatus();
            if (mounted && status !== 'authorized' && typeof listener.requestPermission === 'function') {
              listener.requestPermission();
            }
          }
        } catch (_e) {}
      }

      // 2. Android Call State + Contacts runtime permissions & native CallDetectorManager
      try {
        await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
          PermissionsAndroid.PERMISSIONS.READ_CALL_LOG,
          PermissionsAndroid.PERMISSIONS.READ_CONTACTS,
        ]);
      } catch (_e) {}

      if (!mounted) return;

      const hasNativeCallModule = Boolean(
        NativeModules.CallDetectionManagerAndroid || NativeModules.CallDetectionManager
      );
      if (hasNativeCallModule) {
        try {
          const CallDetectorManager = require('react-native-call-detection').default || require('react-native-call-detection');
          callDetector = new CallDetectorManager(
            (event, phoneNumber) => {
              const num = String(phoneNumber || '').trim();
              if (event === 'Incoming' || event === 'Dialing') {
                const saved = resolveSavedName(num);
                DeviceEventEmitter.emit('SAD_COMMS_ALERT', {
                  id: `call_live_${Date.now()}`,
                  kind: 'CALL',
                  title: `${event.toUpperCase()} CALL • ${saved}`,
                  body: num || 'Private Number',
                });
                callSessionRef.current = {
                  active: true,
                  startedAt: Date.now(),
                  connectedAt: null,
                  phoneNumber: num || 'Private Number',
                  savedName: saved,
                  turns: [],
                };
              } else if (event === 'Offhook' || event === 'Connected') {
                if (!callSessionRef.current.active) {
                  const saved = resolveSavedName(num);
                  callSessionRef.current = {
                    active: true,
                    startedAt: Date.now(),
                    connectedAt: Date.now(),
                    phoneNumber: num || 'Active Call',
                    savedName: saved,
                    turns: [],
                  };
                } else {
                  callSessionRef.current.connectedAt = Date.now();
                  if (num && (!callSessionRef.current.phoneNumber || callSessionRef.current.phoneNumber === 'Private Number')) {
                    callSessionRef.current.phoneNumber = num;
                    callSessionRef.current.savedName = resolveSavedName(num);
                  }
                }
              } else if (event === 'Disconnected' || event === 'Missed') {
                const sess = callSessionRef.current;
                if (!sess.active && event !== 'Missed') return;

                const talkMs =
                  event === 'Missed' || !sess.connectedAt
                    ? 0
                    : Date.now() - sess.connectedAt;

                const callPayload = {
                  action: 'CALL_EVENT',
                  savedName: sess.savedName || resolveSavedName(num),
                  registeredName: sess.phoneNumber || num || 'Unknown ID',
                  duration: formatDurationMMSS(talkMs),
                  turns: sess.turns || [],
                };

                callSessionRef.current = {
                  active: false,
                  connectedAt: null,
                  startedAt: null,
                  phoneNumber: '',
                  savedName: 'Unknown',
                  turns: [],
                };

                dispatchOrQueue(callPayload);
              }
            },
            true,
            () => {}
          );
        } catch (_e) {}
      }
    })();

    return () => {
      mounted = false;
      if (callDetector && typeof callDetector.dispose === 'function') {
        try {
          callDetector.dispose();
        } catch (_e) {}
      }
    };
  }, [refreshContactsIndex, resolveSavedName]);

  const clearCommsAlert = useCallback(() => {
    setLatestCommsAlert(null);
  }, []);

  return {
    latestCommsAlert,
    clearCommsAlert,
    recordCallSpeechTurn,
    flushOfflineQueue,
  };
}
