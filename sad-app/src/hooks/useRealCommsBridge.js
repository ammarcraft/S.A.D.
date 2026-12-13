import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  NativeEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Contacts from 'expo-contacts';
import * as Notifications from 'expo-notifications';

const COMMS_QUEUE_KEY = '@sad_comms_offline_queue_v1';
const TARGET_PACKAGES = {
  'com.whatsapp': 'whatsapp',
  'com.whatsapp.w4b': 'whatsapp',
  whatsapp: 'whatsapp',
  'com.google.android.gm': 'gmail',
  gmail: 'gmail',
  'com.google.android.apps.messaging': 'messages',
  messages: 'messages',
};

function formatDurationMMSS(msOrSec, isSeconds = false) {
  const totalSec = isSeconds
    ? Math.max(0, Math.round(msOrSec || 0))
    : Math.max(0, Math.round((msOrSec || 0) / 1000));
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

function mapNativeNotiToPayload(ev, isRemoved = false) {
  if (!ev) return null;
  const pkg = String(ev.packageName || ev.app || '').toLowerCase();
  const appKey = TARGET_PACKAGES[pkg];
  if (!appKey) return null;

  const title = String(ev.title || '').trim();
  const body = String(ev.body || '').trim();
  const subText = String(ev.emailOrSubText || '').trim();
  const combined = `${subText} ${title} ${body}`;
  const emailMatch = combined.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const emailOrId = emailMatch ? emailMatch[0] : subText || title;
  const sender = String(ev.sender || title || subText || 'Unknown').trim();
  const compartmentKey = appKey === 'gmail' ? emailOrId || sender : sender || emailOrId;

  if (isRemoved) {
    if (!ev.antiDelete) return null;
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
 * Native + Expo Comms Bridge:
 * - Subscribes to NativeEventEmitter(NativeModules.SadCommsModule) for SAD_NATIVE_NOTI,
 *   SAD_NATIVE_NOTI_REMOVED (anti-delete), and SAD_NATIVE_CALL in standalone .apk builds.
 * - Falls back gracefully in Expo Go with zero errors.
 * - Queues payloads in AsyncStorage when offline and flushes automatically on WebSocket reconnect.
 */
export function useRealCommsBridge({
  isConnected,
  sendAction,
  isAccessEnabled = false,
  accessChangeSeq = 0,
}) {
  const nativeModule = NativeModules.SadCommsModule || null;
  const hasNativeCommsModule = Boolean(nativeModule);

  const [latestCommsAlert, setLatestCommsAlert] = useState(null);
  const [notificationAccessEnabled, setNotificationAccessEnabled] = useState(
    !hasNativeCommsModule
  );

  const sendActionRef = useRef(sendAction);
  sendActionRef.current = sendAction;

  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  const isAccessEnabledRef = useRef(Boolean(isAccessEnabled));
  isAccessEnabledRef.current = Boolean(isAccessEnabled);

  const lastToggleSeqRef = useRef(0);
  const discardUntilRef = useRef(0);

  const contactsMapRef = useRef(new Map());
  const callSessionRef = useRef({
    active: false,
    connectedAt: null,
    phoneNumber: '',
    savedName: 'Unknown',
    turns: [],
  });
  const flushingRef = useRef(false);
  const lastNotiFingerprintRef = useRef({ key: '', ts: 0 });

  const checkNativeNotificationAccess = useCallback(async () => {
    if (!nativeModule || typeof nativeModule.isNotificationAccessEnabled !== 'function') {
      setNotificationAccessEnabled(true);
      return true;
    }
    try {
      const enabled = await nativeModule.isNotificationAccessEnabled();
      setNotificationAccessEnabled(Boolean(enabled));
      return Boolean(enabled);
    } catch (_e) {
      return false;
    }
  }, [nativeModule]);

  const openNotificationAccessSettings = useCallback(() => {
    if (nativeModule && typeof nativeModule.openNotificationAccessSettings === 'function') {
      try {
        nativeModule.openNotificationAccessSettings();
      } catch (_e) {}
    }
  }, [nativeModule]);

  const flushOfflineQueue = useCallback(async () => {
    if (
      !isAccessEnabledRef.current ||
      flushingRef.current ||
      !isConnectedRef.current ||
      !sendActionRef.current
    ) {
      return;
    }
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
    if (!payload || !isAccessEnabledRef.current) return false;

    if (payload.action === 'NOTI_EVENT') {
      const fp = `${payload.app}|${payload.sender}|${payload.body}`;
      const now = Date.now();
      if (lastNotiFingerprintRef.current.key === fp && now - lastNotiFingerprintRef.current.ts < 1200) {
        return true;
      }
      lastNotiFingerprintRef.current = { key: fp, ts: now };

      setLatestCommsAlert({
        id: `noti_${now}`,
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

  useEffect(() => {
    if (isConnected && isAccessEnabled) {
      flushOfflineQueue();
    }
  }, [isConnected, isAccessEnabled, flushOfflineQueue]);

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

  const recordCallSpeechTurn = useCallback((speaker, text) => {
    if (!isAccessEnabledRef.current) return;
    const clean = String(text || '').trim();
    if (!clean || !callSessionRef.current.active) return;
    const turns = callSessionRef.current.turns;
    const label = speaker === 'Ammar' ? 'Ammar' : callSessionRef.current.savedName || 'Caller';
    const last = turns[turns.length - 1];
    if (last && last.speaker === label && last.text === clean) return;
    turns.push({ speaker: label, text: clean });
  }, []);

  // Enforce hard privacy cut-off & auto-check notification access when toggled ON
  useEffect(() => {
    if (!isAccessEnabled) {
      setLatestCommsAlert(null);
      callSessionRef.current = {
        active: false,
        connectedAt: null,
        phoneNumber: '',
        savedName: 'Unknown',
        turns: [],
      };
      lastNotiFingerprintRef.current = { key: '', ts: 0 };
      AsyncStorage.removeItem(COMMS_QUEUE_KEY).catch(() => {});
      return;
    }

    if (accessChangeSeq > 0 && accessChangeSeq !== lastToggleSeqRef.current) {
      lastToggleSeqRef.current = accessChangeSeq;
      checkNativeNotificationAccess().then((enabled) => {
        if (!enabled && nativeModule) {
          openNotificationAccessSettings();
        }
      });
    }
  }, [
    isAccessEnabled,
    accessChangeSeq,
    checkNativeNotificationAccess,
    nativeModule,
    openNotificationAccessSettings,
  ]);

  // Subscribe to native SadCommsModule events + Expo listeners + AppState refresh ONLY when isAccessEnabled === true
  useEffect(() => {
    if (!isAccessEnabled) {
      return;
    }

    let mounted = true;
    discardUntilRef.current = Date.now() + 250;
    refreshContactsIndex();
    checkNativeNotificationAccess();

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

    const nativeSubs = [];
    if (nativeModule) {
      const emitter = new NativeEventEmitter(nativeModule);

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_NOTI', (ev) => {
          if (!mounted || !isAccessEnabledRef.current) return;
          if (Date.now() < discardUntilRef.current) return;
          const payload = mapNativeNotiToPayload(ev, false);
          if (payload) dispatchPayload(payload);
        })
      );

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_NOTI_REMOVED', (ev) => {
          if (!mounted || !isAccessEnabledRef.current) return;
          if (Date.now() < discardUntilRef.current) return;
          const payload = mapNativeNotiToPayload(ev, true);
          if (payload) dispatchPayload(payload);
        })
      );

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_CALL', (ev) => {
          if (!mounted || !ev || !isAccessEnabledRef.current) return;
          if (Date.now() < discardUntilRef.current) return;
          const status = String(ev.status || '');
          const regName = String(ev.registeredName || '').trim();
          const resolvedSaved =
            ev.savedName && ev.savedName !== regName
              ? String(ev.savedName)
              : resolveSavedName(regName);

          if (status === 'RINGING' || status === 'OFFHOOK') {
            setLatestCommsAlert({
              id: `call_live_${Date.now()}`,
              kind: 'CALL',
              title: `${status === 'RINGING' ? 'INCOMING' : 'ACTIVE'} CALL • ${resolvedSaved}`,
              body: regName || 'Line active',
            });
            if (!callSessionRef.current.active) {
              callSessionRef.current = {
                active: true,
                connectedAt: status === 'OFFHOOK' ? Date.now() : null,
                phoneNumber: regName,
                savedName: resolvedSaved,
                turns: [],
              };
            } else {
              if (status === 'OFFHOOK' && !callSessionRef.current.connectedAt) {
                callSessionRef.current.connectedAt = Date.now();
              }
              if (resolvedSaved && resolvedSaved !== 'Unknown') {
                callSessionRef.current.savedName = resolvedSaved;
              }
            }
          } else if (status === 'ENDED') {
            const turns = callSessionRef.current.active ? callSessionRef.current.turns : [];
            const durationStr = formatDurationMMSS(Number(ev.durationSec || 0), true);
            callSessionRef.current = {
              active: false,
              connectedAt: null,
              phoneNumber: '',
              savedName: 'Unknown',
              turns: [],
            };
            dispatchPayload({
              action: 'CALL_EVENT',
              savedName: resolvedSaved || 'Unknown',
              registeredName: regName || 'Unknown ID',
              duration: durationStr,
              turns,
            });
          }
        })
      );

      if (typeof nativeModule.flushPendingEvents === 'function') {
        try {
          nativeModule.flushPendingEvents();
        } catch (_e) {}
      }
    }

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
        checkNativeNotificationAccess();
        if (nativeModule && typeof nativeModule.flushPendingEvents === 'function') {
          try {
            nativeModule.flushPendingEvents();
          } catch (_e) {}
        }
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
      nativeSubs.forEach((s) => s.remove());
      notiReceivedSub.remove();
      notiResponseSub.remove();
      appStateSub.remove();
      internalSub.remove();
    };
  }, [
    isAccessEnabled,
    nativeModule,
    checkNativeNotificationAccess,
    dispatchPayload,
    flushOfflineQueue,
    refreshContactsIndex,
    resolveSavedName,
  ]);

  const clearCommsAlert = useCallback(() => {
    setLatestCommsAlert(null);
  }, []);

  return {
    hasNativeCommsModule,
    notificationAccessEnabled,
    openNotificationAccessSettings,
    latestCommsAlert,
    clearCommsAlert,
    recordCallSpeechTurn,
    flushOfflineQueue,
  };
}
