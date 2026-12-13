import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Contacts from 'expo-contacts';
import * as Notifications from 'expo-notifications';

const COMMS_QUEUE_KEY = '@sad_comms_offline_queue_v1';
const TARGET_PACKAGES = {
  'com.whatsapp': 'whatsapp',
  whatsapp: 'whatsapp',
  'com.google.android.gm': 'gmail',
  gmail: 'gmail',
  'com.google.android.apps.messaging': 'messages',
  messages: 'messages',
};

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

function mapExpoNotificationToPayload(notification) {
  const content = notification?.request?.content;
  if (!content) return null;

  const data = content.data && typeof content.data === 'object' ? content.data : {};
  const rawApp = String(data.app || data.packageName || data.source || '').toLowerCase();
  const appKey = TARGET_PACKAGES[rawApp];
  if (!appKey) return null;

  const title = String(content.title || data.title || '').trim();
  const body = String(content.body || data.body || '').trim();
  const sender = String(data.sender || title || 'Unknown').trim();
  const emailOrId = String(data.emailOrId || data.email || data.phone || title || '').trim();
  const compartmentKey = appKey === 'gmail' ? emailOrId || sender : sender || emailOrId;

  const isDeleted =
    data.isRemoved === true ||
    data.deleted === true ||
    /this message was deleted|message was deleted|deleted this message/i.test(body);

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
    body,
  };
}

/**
 * Expo-compatible Comms Bridge using expo-contacts, expo-notifications, AppState,
 * and AsyncStorage offline queue (no legacy AGP-breaking native Gradle dependencies).
 */
export function useRealCommsBridge({ isConnected, sendAction }) {
  const [latestCommsAlert, setLatestCommsAlert] = useState(null);

  const sendActionRef = useRef(sendAction);
  sendActionRef.current = sendAction;

  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  const contactsMapRef = useRef(new Map());
  const callSessionRef = useRef({
    active: false,
    connectedAt: null,
    phoneNumber: '',
    savedName: 'Unknown',
    turns: [],
  });
  const flushingRef = useRef(false);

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

  const dispatchPayload = useCallback(async (payload) => {
    if (!payload) return false;

    if (payload.action === 'NOTI_EVENT') {
      setLatestCommsAlert({
        id: `noti_${Date.now()}`,
        kind: 'NOTI',
        title: `${String(payload.app || 'MSG').toUpperCase()} • ${payload.sender || 'Alert'}`,
        body: payload.body || payload.title || 'New incoming message',
      });
    } else if (payload.action === 'CALL_EVENT') {
      setLatestCommsAlert({
        id: `call_${Date.now()}`,
        kind: 'CALL',
        title: `CALL • ${payload.savedName || 'Unknown'}`,
        body: `${payload.registeredName || ''} (${payload.duration || '00m 00s'})`.trim(),
      });
    }

    if (isConnectedRef.current && sendActionRef.current) {
      const ok = sendActionRef.current(payload);
      if (ok) return true;
    }
    await enqueueCommsPayload(payload);
    return false;
  }, []);

  // Flush queued events whenever WebSocket connects
  useEffect(() => {
    if (isConnected) {
      flushOfflineQueue();
    }
  }, [isConnected, flushOfflineQueue]);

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

  const startCallSession = useCallback(
    (phoneNumber) => {
      const num = String(phoneNumber || '').trim();
      const saved = resolveSavedName(num);
      setLatestCommsAlert({
        id: `call_live_${Date.now()}`,
        kind: 'CALL',
        title: `CALL • ${saved}`,
        body: num || 'Active Call',
      });
      callSessionRef.current = {
        active: true,
        connectedAt: Date.now(),
        phoneNumber: num || 'Active Call',
        savedName: saved,
        turns: [],
      };
    },
    [resolveSavedName]
  );

  const endCallSession = useCallback(
    (missed = false) => {
      const sess = callSessionRef.current;
      if (!sess.active) return;

      const talkMs = missed || !sess.connectedAt ? 0 : Date.now() - sess.connectedAt;
      const payload = {
        action: 'CALL_EVENT',
        savedName: sess.savedName || resolveSavedName(sess.phoneNumber),
        registeredName: sess.phoneNumber || 'Unknown ID',
        duration: formatDurationMMSS(talkMs),
        turns: sess.turns || [],
      };

      callSessionRef.current = {
        active: false,
        connectedAt: null,
        phoneNumber: '',
        savedName: 'Unknown',
        turns: [],
      };

      dispatchPayload(payload);
    },
    [dispatchPayload, resolveSavedName]
  );

  const recordCallSpeechTurn = useCallback((speaker, text) => {
    const clean = String(text || '').trim();
    if (!clean || !callSessionRef.current.active) return;
    const turns = callSessionRef.current.turns;
    const label = speaker === 'Ammar' ? 'Ammar' : callSessionRef.current.savedName || 'Caller';
    const last = turns[turns.length - 1];
    if (last && last.speaker === label && last.text === clean) return;
    turns.push({ speaker: label, text: clean });
  }, []);

  // Initialize Contacts, Notifications listeners, and AppState lifecycle sync
  useEffect(() => {
    let mounted = true;
    refreshContactsIndex();

    (async () => {
      if (Platform.OS === 'android') {
        try {
          await PermissionsAndroid.requestMultiple([
            PermissionsAndroid.PERMISSIONS.READ_CONTACTS,
            PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
            PermissionsAndroid.PERMISSIONS.READ_CALL_LOG,
          ]);
        } catch (_e) {}
      }

      try {
        await Notifications.requestPermissionsAsync();
      } catch (_e) {}
    })();

    const notiReceivedSub = Notifications.addNotificationReceivedListener((notification) => {
      if (!mounted) return;
      const payload = mapExpoNotificationToPayload(notification);
      if (payload) dispatchPayload(payload);
    });

    const notiResponseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      if (!mounted) return;
      const payload = mapExpoNotificationToPayload(response?.notification);
      if (payload) dispatchPayload(payload);
    });

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        refreshContactsIndex();
        if (isConnectedRef.current) {
          flushOfflineQueue();
        }
      }
    });

    const internalSub = DeviceEventEmitter.addListener('SAD_COMMS_EVENT', (payload) => {
      if (mounted && payload) dispatchPayload(payload);
    });

    return () => {
      mounted = false;
      notiReceivedSub.remove();
      notiResponseSub.remove();
      appStateSub.remove();
      internalSub.remove();
    };
  }, [dispatchPayload, flushOfflineQueue, refreshContactsIndex]);

  const clearCommsAlert = useCallback(() => {
    setLatestCommsAlert(null);
  }, []);

  return {
    latestCommsAlert,
    clearCommsAlert,
    startCallSession,
    endCallSession,
    recordCallSpeechTurn,
    flushOfflineQueue,
  };
}
