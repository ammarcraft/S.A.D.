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
import * as ContactsLegacy from 'expo-contacts/legacy';
import * as FileSystem from 'expo-file-system/legacy';
import * as Notifications from 'expo-notifications';
import {
  computeNotiDedupKey,
  computeNotiFingerprint,
  createNotiDedupCache,
  extractPhoneNumber,
  formatFullNotiDateTime,
  isGenericCallLabel,
  lookupSavedContactMatch,
  normalizeAvatarDataUri,
  normalizeContactNameKey,
  normalizePhone10,
  NOTI_CONTENT_CACHE_KEY,
  NOTI_DEDUP_TTL_MS,
  parseCallerIdNotification,
  parseGmailNotification,
  parseMessagingNotificationLines,
  parseWhatsAppCallNotification,
  renameCallContactGroup,
  summarizeCallTranscript,
  upsertCallContactGroup,
  upsertNotificationGroup,
} from '../utils/commsParser';

export const OFFLINE_EVENT_QUEUE_KEY = '@sad_offline_event_queue';
export const CALL_CONTACTS_STORAGE_KEY = '@sad_call_contacts_v1';
export const NOTI_GROUPS_STORAGE_KEY = '@sad_noti_groups_v1';
export const SEEN_NOTI_FINGERPRINTS_KEY = '@sad_seen_noti_fingerprints';
export const AVATAR_CACHE_STORAGE_KEY = '@sad_contact_avatars';
export const ACTIVE_CALL_SESSION_KEY = '@sad_active_call_session';
export const RESET_V1_FLAG_KEY = '@sad_reset_v1';
const MAX_OFFLINE_QUEUE = 500;
const MAX_SEEN_FINGERPRINTS = 1500;
const MAX_AVATAR_CACHE = 200;
const NOTI_DEDUP_WINDOW_MS = NOTI_DEDUP_TTL_MS; // 24-hour content deduplication window

const TARGET_PACKAGES = {
  'com.whatsapp': 'whatsapp',
  'com.whatsapp.w4b': 'whatsapp',
  whatsapp: 'whatsapp',
  'com.google.android.gm': 'gmail',
  gmail: 'gmail',
  'com.google.android.apps.messaging': 'messages',
  messages: 'messages',
  'com.google.android.as': 'live_caption',
  live_caption: 'live_caption',
  'com.google.android.dialer': 'dialer',
  'com.android.dialer': 'dialer',
  'com.android.incallui': 'dialer',
  'com.android.phone': 'dialer',
  'com.truecaller': 'dialer',
  dialer: 'dialer',
  truecaller: 'dialer',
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

function makeEventId(prefix = 'evt') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

async function readOfflineQueue() {
  try {
    const raw = await AsyncStorage.getItem(OFFLINE_EVENT_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_e) {
    return [];
  }
}

async function writeOfflineQueue(list) {
  const capped = (Array.isArray(list) ? list : []).slice(-MAX_OFFLINE_QUEUE);
  try {
    await AsyncStorage.setItem(OFFLINE_EVENT_QUEUE_KEY, JSON.stringify(capped));
  } catch (_e) {}
  return capped.length;
}

function buildStructuredOfflineEvent(payload) {
  const now = payload.timestamp || Date.now();
  const actUpper = String(payload.action || payload.type || '').toUpperCase();
  if (actUpper === 'CALL_EVENT' || actUpper === 'CALL_ENDED') {
    const src = payload.callSource || 'SIM_CALL';
    const media = payload.callMedia || 'VOICE';
    const cid = payload.callId || payload.id || makeEventId('call');
    const cState = payload.callState || (actUpper === 'CALL_ENDED' ? 'IDLE' : 'IDLE');
    return {
      id: cid,
      callId: cid,
      type: actUpper === 'CALL_ENDED' ? 'CALL_ENDED' : payload.callType || cState || 'CALL_EVENT',
      callState: cState,
      callType: payload.callType || payload.direction || 'INCOMING',
      direction: payload.direction || payload.callType || 'INCOMING',
      callSource: src,
      callMedia: media,
      app: src === 'WHATSAPP_CALL' ? 'whatsapp' : 'phone',
      sender: payload.callerName || payload.savedName || payload.number || 'Private Number',
      senderEmail: payload.registeredName || '',
      subject: `${src === 'WHATSAPP_CALL' ? `WHATSAPP ${media}` : 'SIM CALL'} • ${cState} (${payload.duration || '00m 00s'})`,
      body: payload.callSummary?.tldr || `${payload.callType || 'CALL'} • ${payload.duration || '00m 00s'}`,
      otp: '',
      startTimeMs: Number(payload.startTimeMs) || now,
      durationSec: Number(payload.durationSec) || 0,
      duration: payload.duration || '00m 00s',
      callerName: payload.callerName || payload.savedName || payload.number || 'Private Number',
      savedName: payload.savedName || payload.callerName || payload.number || 'Private Number',
      registeredName: payload.registeredName || '',
      number: payload.number || '',
      isUnsaved: Boolean(payload.isUnsaved),
      chatTranscript: Array.isArray(payload.chatTranscript) ? payload.chatTranscript : (Array.isArray(payload.callChat) ? payload.callChat : []),
      callChat: Array.isArray(payload.callChat) ? payload.callChat : [],
      callSummary: payload.callSummary || null,
      timestamp: now,
    };
  }

  return {
    id: payload.id || makeEventId('noti'),
    type: payload.action === 'NOTI_DELETED_ON_PHONE' ? 'NOTI_DELETED_ON_PHONE' : 'NOTI_EVENT',
    app: payload.app || 'messages',
    sender: payload.sender || 'Unknown',
    senderEmail: payload.senderEmail || payload.emailOrId || '',
    compartmentTitle: payload.compartmentTitle || payload.groupName || payload.sender || 'Unknown',
    isGroup: Boolean(payload.isGroup),
    groupName: payload.groupName || '',
    subject: payload.subject || payload.title || '',
    title: payload.title || payload.subject || '',
    body: payload.body || '',
    fullBody: payload.fullBody || payload.body || '',
    bigText: payload.bigText || '',
    textLines: payload.textLines || '',
    summaryText: payload.summaryText || '',
    to: payload.to || '',
    otp: payload.otp || '',
    dateTime: payload.dateTime || formatFullNotiDateTime(now),
    sourceTimestamp: payload.sourceTimestamp || now,
    fingerprint: payload.fingerprint || '',
    dedupKey: payload.dedupKey || computeNotiDedupKey(payload),
    avatarBase64: payload.avatarBase64 || '',
    callChat: null,
    callSummary: null,
    timestamp: now,
  };
}

function mapRawNotificationToPayloads(ev, isRemoved = false) {
  if (!ev) return [];
  const pkg = String(ev.packageName || ev.app || '').toLowerCase();
  const appKey = TARGET_PACKAGES[pkg];
  if (!appKey) return [];

  if (appKey === 'live_caption') {
    if (isRemoved) return [];
    const captionText = String(ev.bigText || ev.body || ev.text || ev.textLines || ev.title || '').trim();
    if (!captionText) return [];
    return [{ action: 'LIVE_CAPTION_TEXT', text: captionText, timestamp: Date.now() }];
  }

  if (appKey === 'dialer') {
    if (isRemoved) return [];
    const parsedCallerId = parseCallerIdNotification(ev);
    const dialerBlob = `${ev.title || ''} ${ev.body || ''} ${ev.bigText || ''}`;
    const isOutgoingHint = /\b(?:dialing|calling|outgoing\s+call)\b/i.test(dialerBlob);
    if (!parsedCallerId && !isOutgoingHint) return [];
    return [
      {
        action: 'CALLER_ID_HINT',
        packageName: pkg,
        number: parsedCallerId?.number || '',
        registeredName: parsedCallerId?.registeredName || '',
        callTypeHint: isOutgoingHint ? 'OUTGOING' : '',
        timestamp: Number(ev.sourceTimestamp) || Number(ev.timestamp) || Date.now(),
      },
    ];
  }

  if (appKey === 'whatsapp') {
    const waCall = parseWhatsAppCallNotification(ev, isRemoved);
    if (waCall) {
      return [{ action: 'WA_CALL_STATE', ...waCall }];
    }
  }

  if (isRemoved) {
    const fallbackSender = String(ev.sender || ev.title || '').trim() || 'Unknown';
    if (!ev.antiDelete) return [];
    return [
      {
        id: makeEventId('del'),
        action: 'NOTI_DELETED_ON_PHONE',
        app: appKey,
        sender: fallbackSender,
        compartmentTitle: ev.conversationTitle || fallbackSender,
        timestamp: Date.now(),
      },
    ];
  }

  const notiTs =
    Number(ev.sourceTimestamp) ||
    Number(ev.when) ||
    Number(ev.postTime) ||
    Number(ev.timestamp) ||
    Date.now();
  const notiDateTime = formatFullNotiDateTime(notiTs);
  const avatarBase64 =
    normalizeAvatarDataUri(ev.avatarBase64) ||
    normalizeAvatarDataUri(ev.largeIcon) ||
    normalizeAvatarDataUri(ev.iconLarge) ||
    normalizeAvatarDataUri(ev.icon) ||
    normalizeAvatarDataUri(ev.senderPersonIcon) ||
    normalizeAvatarDataUri(ev.senderIcon) ||
    normalizeAvatarDataUri(ev.bigPicture) ||
    '';

  if (appKey === 'gmail') {
    const parsed = parseGmailNotification(ev);
    const fpInfo = computeNotiFingerprint(
      'gmail',
      parsed.sender,
      `${parsed.subject || ''} ${parsed.body || ''}`.trim() || parsed.body,
      notiTs
    );
    return [
      {
        id: makeEventId('mail'),
        action: 'NOTI_EVENT',
        app: 'gmail',
        sender: parsed.sender,
        senderEmail: parsed.senderEmail,
        emailOrId: parsed.senderEmail || parsed.sender,
        compartmentTitle: parsed.sender,
        isGroup: false,
        groupName: '',
        subject: parsed.subject,
        title: parsed.subject || parsed.sender,
        body: parsed.body,
        fullBody: parsed.fullBody || parsed.body,
        bigText: ev.bigText || '',
        textLines: ev.textLines || '',
        summaryText: ev.summaryText || '',
        to: parsed.to || '',
        otp: parsed.otp || '',
        avatarBase64,
        dateTime: notiDateTime,
        sourceTimestamp: notiTs,
        fingerprint: fpInfo.fp,
        baseKey: fpInfo.baseKey,
        timestamp: notiTs,
      },
    ];
  }

  const parsedLines = parseMessagingNotificationLines(ev, appKey);
  if (!parsedLines || parsedLines.length === 0) return [];

  return parsedLines.map((parsedMsg) => {
    const lineTs = Number(parsedMsg.sourceTimestamp) || notiTs;
    return {
      id: makeEventId('msg'),
      action: 'NOTI_EVENT',
      app: appKey,
      sender: parsedMsg.sender,
      senderEmail: '',
      emailOrId: parsedMsg.sender,
      compartmentTitle: parsedMsg.compartmentTitle || parsedMsg.groupName || parsedMsg.sender,
      isGroup: Boolean(parsedMsg.isGroup),
      groupName: parsedMsg.groupName || '',
      subject: parsedMsg.subject,
      title: parsedMsg.subject || parsedMsg.sender,
      body: parsedMsg.body,
      otp: parsedMsg.otp || '',
      avatarBase64,
      dateTime: formatFullNotiDateTime(lineTs),
      sourceTimestamp: lineTs,
      fingerprint: parsedMsg.fingerprint,
      baseKey: parsedMsg.baseKey,
      timestamp: lineTs,
    };
  });
}

function mapRawNotificationToPayload(ev, isRemoved = false) {
  const list = mapRawNotificationToPayloads(ev, isRemoved);
  return list.length > 0 ? list[list.length - 1] : null;
}

function mapExpoNotificationToPayload(notification) {
  const content = notification?.request?.content;
  if (!content) return null;
  const data = content.data && typeof content.data === 'object' ? content.data : {};
  const rawApp = String(data.app || data.packageName || data.source || '').toLowerCase();
  if (!TARGET_PACKAGES[rawApp]) return null;

  const isRemoved =
    data.isRemoved === true ||
    data.deleted === true ||
    /this message was deleted|message was deleted|deleted this message/i.test(String(content.body || data.body || ''));

  return mapRawNotificationToPayload(
    {
      packageName: rawApp,
      category: data.category || '',
      title: content.title || data.title,
      body: content.body || data.body,
      bigText: data.bigText || content.body,
      textLines: data.textLines,
      conversationTitle: data.conversationTitle,
      messages: data.messages,
      emailOrSubText: data.subText || data.emailOrSubText,
      sender: data.sender,
      subject: data.subject,
      isGroupSummary: Boolean(data.isGroupSummary),
      antiDelete: isRemoved,
    },
    isRemoved
  );
}

/**
 * Full-Day Offline Comms Queue + Real Calls/Notifications + Two-Way Call Transcript Hook:
 * - Persists offline call & notification events into @sad_offline_event_queue (up to 500 events)
 * - Auto-flushes chronologically via BATCH_SYNC on reconnect and clears acked IDs upon SYNC_ACK
 * - Gmail parser ignores user's own ammarkhan6211@gmail.com and android.subText
 * - Google Messages parser filters group summaries, dedups 5s window, and extracts OTPs
 * - Tracks live RINGING/OFFHOOK/IDLE/MISSED call chat + Android Live Caption + Call Summary
 */
export function useRealCommsBridge({
  isConnected = false,
  sendAction = null,
  checkNotiDedup = null,
  clearNotiDedupCache = null,
  isAccessEnabled = false,
  accessChangeSeq = 0,
} = {}) {
  const nativeModule = NativeModules.SadCommsModule || null;
  const hasNativeCommsModule = Boolean(nativeModule);

  const [latestCommsAlert, setLatestCommsAlert] = useState(null);
  const [notificationAccessEnabled, setNotificationAccessEnabled] = useState(!hasNativeCommsModule);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [activeSpeaker, setActiveSpeaker] = useState('ME'); // 'ME' (YOU right) | 'CALLER' (left)
  const [callSession, setCallSession] = useState({
    active: false,
    callId: '',
    callState: 'IDLE',
    callType: 'INCOMING',
    callSource: 'SIM_CALL',
    callMedia: 'VOICE',
    connectedAt: null,
    phoneNumber: '',
    number: '',
    isUnsaved: false,
    savedName: 'Unknown',
    registeredName: '',
    duration: '00m 00s',
    callChat: [],
  });
  const [lastCallSummaryRecord, setLastCallSummaryRecord] = useState(null);
  const [callContacts, setCallContacts] = useState([]);
  const [notiGroups, setNotiGroups] = useState({ whatsapp: {}, gmail: {}, messages: {} });

  const sendActionRef = useRef(sendAction);
  sendActionRef.current = sendAction;

  const checkNotiDedupRef = useRef(checkNotiDedup);
  checkNotiDedupRef.current = checkNotiDedup;

  const clearNotiDedupCacheRef = useRef(clearNotiDedupCache);
  clearNotiDedupCacheRef.current = clearNotiDedupCache;

  const localDedupCacheRef = useRef(null);
  if (!localDedupCacheRef.current) {
    localDedupCacheRef.current = createNotiDedupCache({
      storage: AsyncStorage,
      storageKey: NOTI_CONTENT_CACHE_KEY,
    });
  }

  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;

  const isAccessEnabledRef = useRef(Boolean(isAccessEnabled));
  isAccessEnabledRef.current = Boolean(isAccessEnabled);

  const activeSpeakerRef = useRef(activeSpeaker);
  activeSpeakerRef.current = activeSpeaker;

  const callSessionRef = useRef(callSession);
  callSessionRef.current = callSession;
  const activeCallBgRef = useRef({ active: false, callChat: [] });
  const queueMutexRef = useRef(Promise.resolve());

  const lastToggleSeqRef = useRef(0);
  const discardUntilRef = useRef(0);
  const contactsMapRef = useRef(new Map());
  const contactsByNameMapRef = useRef(new Map());
  const contactsPhotoMapRef = useRef(new Map());
  const callerIdCacheRef = useRef(new Map());
  const latestDialerHintRef = useRef(null);
  const flushingRef = useRef(false);
  const inFlightBatchIdsRef = useRef([]);
  const lastNotiDedupRef = useRef(new Map());
  const seenFingerprintsRef = useRef(new Set());
  const seenBaseTsRef = useRef(new Map());
  const avatarCacheRef = useRef(new Map());
  const callStartedEmittedRef = useRef('');
  const lastCaptionTextRef = useRef({ text: '', ts: 0 });

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const resetDone = await AsyncStorage.getItem(RESET_V1_FLAG_KEY);
        if (resetDone !== 'true') {
          await AsyncStorage.multiRemove([
            OFFLINE_EVENT_QUEUE_KEY,
            CALL_CONTACTS_STORAGE_KEY,
            NOTI_GROUPS_STORAGE_KEY,
            SEEN_NOTI_FINGERPRINTS_KEY,
          ]);
          await AsyncStorage.setItem(RESET_V1_FLAG_KEY, 'true');
          if (mounted) {
            seenFingerprintsRef.current.clear();
            seenBaseTsRef.current.clear();
            setOfflineQueueCount(0);
            setCallContacts([]);
            setNotiGroups({ whatsapp: {}, gmail: {}, messages: {} });
            setLastCallSummaryRecord(null);
          }
          return;
        }
      } catch (_e) {}

      readOfflineQueue().then((list) => {
        if (mounted) setOfflineQueueCount(list.length);
      });
      AsyncStorage.getItem(SEEN_NOTI_FINGERPRINTS_KEY)
        .then((raw) => {
          if (!raw) return;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const nextSet = new Set();
            const nextBase = new Map();
            for (const fp of parsed.slice(-MAX_SEEN_FINGERPRINTS)) {
              const s = String(fp || '').trim();
              if (!s) continue;
              nextSet.add(s);
              const lastPipe = s.lastIndexOf('|');
              if (lastPipe > 0) {
                const baseKey = s.slice(0, lastPipe);
                const ts = Number(s.slice(lastPipe + 1)) || 0;
                const prev = nextBase.get(baseKey) || 0;
                if (ts > prev) nextBase.set(baseKey, ts);
              }
            }
            seenFingerprintsRef.current = nextSet;
            seenBaseTsRef.current = nextBase;
          }
        })
        .catch(() => {});
      AsyncStorage.getItem(AVATAR_CACHE_STORAGE_KEY)
        .then((raw) => {
          if (!raw) return;
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            const nextAv = new Map();
            for (const [k, v] of Object.entries(parsed)) {
              if (v && typeof v === 'object' && v.uri) {
                nextAv.set(k, { uri: String(v.uri), sentToPc: Boolean(v.sentToPc) });
              }
            }
            avatarCacheRef.current = nextAv;
          }
        })
        .catch(() => {});
      AsyncStorage.getItem(ACTIVE_CALL_SESSION_KEY)
        .then((raw) => {
          if (!raw || !mounted) return;
          const parsed = JSON.parse(raw);
          if (parsed && parsed.active && parsed.startTimeMs) {
            activeCallBgRef.current = {
              ...parsed,
              connectedAt: parsed.startTimeMs,
              callChat: Array.isArray(parsed.callChat) ? parsed.callChat : [],
            };
            callStartedEmittedRef.current = parsed.callId || '';
            setCallSession({
              ...parsed,
              connectedAt: parsed.startTimeMs,
              callChat: Array.isArray(parsed.callChat) ? parsed.callChat : [],
            });
          }
        })
        .catch(() => {});
      AsyncStorage.getItem(CALL_CONTACTS_STORAGE_KEY)
        .then((raw) => {
          if (!raw || !mounted) return;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setCallContacts(parsed);
        })
        .catch(() => {});
      AsyncStorage.getItem(NOTI_GROUPS_STORAGE_KEY)
        .then((raw) => {
          if (!raw || !mounted) return;
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            setNotiGroups({
              whatsapp: parsed.whatsapp || {},
              gmail: parsed.gmail || {},
              messages: parsed.messages || {},
            });
          }
        })
        .catch(() => {});
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const persistNotificationItem = useCallback((payload) => {
    if (!payload) return;
    setNotiGroups((prev) => {
      const next = upsertNotificationGroup(prev, payload);
      AsyncStorage.setItem(NOTI_GROUPS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const persistContactCall = useCallback((record) => {
    if (!record) return;
    setCallContacts((prev) => {
      const next = upsertCallContactGroup(prev, record);
      AsyncStorage.setItem(CALL_CONTACTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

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

  const runQueueSerialized = useCallback((fn) => {
    const next = queueMutexRef.current.then(fn, fn);
    queueMutexRef.current = next.catch(() => {});
    return next;
  }, []);

  const enqueueOfflineStructuredEvent = useCallback(
    (rawPayload, { upsertById = false } = {}) =>
      runQueueSerialized(async () => {
        const structured = buildStructuredOfflineEvent(rawPayload);
        const list = await readOfflineQueue();
        let next;
        if (upsertById && structured.id) {
          const idx = list.findIndex((item) => item.id === structured.id);
          if (idx >= 0) {
            next = [...list];
            next[idx] = structured;
          } else {
            next = [...list, structured];
          }
        } else {
          next = [...list, structured];
        }
        const len = await writeOfflineQueue(next.slice(-MAX_OFFLINE_QUEUE));
        setOfflineQueueCount(len);
        return structured;
      }),
    [runQueueSerialized]
  );

  const handleSyncAck = useCallback(
    (ackMsg) =>
      runQueueSerialized(async () => {
        const ackedIds =
          Array.isArray(ackMsg?.syncedIds) && ackMsg.syncedIds.length > 0
            ? new Set(ackMsg.syncedIds)
            : new Set(inFlightBatchIdsRef.current);
        inFlightBatchIdsRef.current = [];
        if (ackedIds.size === 0) return;

        const current = await readOfflineQueue();
        const remaining = current.filter((item) => !ackedIds.has(item.id));
        const len = await writeOfflineQueue(remaining);
        setOfflineQueueCount(len);
      }),
    [runQueueSerialized]
  );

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
      const list = await readOfflineQueue();
      if (list.length === 0) {
        setOfflineQueueCount(0);
        return;
      }
      const chronological = [...list].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      inFlightBatchIdsRef.current = chronological.map((e) => e.id).filter(Boolean);
      const sent = sendActionRef.current({
        type: 'BATCH_SYNC',
        action: 'BATCH_SYNC',
        events: chronological,
      });
      if (!sent) {
        inFlightBatchIdsRef.current = [];
      }
    } catch (_e) {
    } finally {
      flushingRef.current = false;
    }
  }, []);

  const checkAndRecordNotiFingerprint = useCallback((payload) => {
    const appKey = String(payload.app || 'messages').toLowerCase();
    const comp =
      payload.compartmentTitle || payload.groupName || payload.sender || payload.senderEmail || '';
    const msgText =
      appKey === 'gmail'
        ? `${payload.subject || ''} ${payload.body || ''}`.trim() || payload.body || ''
        : payload.body || payload.subject || '';
    const sourceTs = Number(payload.sourceTimestamp) || Number(payload.timestamp) || Date.now();
    const computed = computeNotiFingerprint(appKey, comp, msgText, sourceTs);
    const fp = payload.fingerprint || computed.fp;
    const baseKey = payload.baseKey || computed.baseKey;

    if (seenFingerprintsRef.current.has(fp)) {
      return { accepted: false, fp, baseKey, sourceTs };
    }
    if (seenBaseTsRef.current.has(baseKey)) {
      const prevTs = seenBaseTsRef.current.get(baseKey) || 0;
      if (sourceTs <= prevTs || Math.abs(sourceTs - prevTs) <= NOTI_DEDUP_WINDOW_MS) {
        return { accepted: false, fp, baseKey, sourceTs };
      }
    }

    seenFingerprintsRef.current.add(fp);
    if (seenFingerprintsRef.current.size > MAX_SEEN_FINGERPRINTS) {
      const trimmed = Array.from(seenFingerprintsRef.current).slice(-MAX_SEEN_FINGERPRINTS);
      seenFingerprintsRef.current = new Set(trimmed);
    }
    seenBaseTsRef.current.set(baseKey, Math.max(sourceTs, seenBaseTsRef.current.get(baseKey) || 0));
    AsyncStorage.setItem(
      SEEN_NOTI_FINGERPRINTS_KEY,
      JSON.stringify(Array.from(seenFingerprintsRef.current).slice(-MAX_SEEN_FINGERPRINTS))
    ).catch(() => {});

    return { accepted: true, fp, baseKey, sourceTs };
  }, []);

  const resolveContactPhotoFromAddressBook = useCallback(async (displayName, rawPhone) => {
    const cleanName = String(displayName || '').trim();
    const normPhone = normalizePhone10(rawPhone || cleanName);
    let uriCandidate =
      (normPhone && contactsPhotoMapRef.current.get(normPhone)) ||
      (cleanName && contactsPhotoMapRef.current.get(cleanName.toLowerCase())) ||
      '';

    if (!uriCandidate && cleanName && typeof ContactsLegacy?.getContactsAsync === 'function') {
      try {
        const perm = await Contacts.getPermissionsAsync();
        if (perm?.granted) {
          const searchRes = await ContactsLegacy.getContactsAsync({
            name: cleanName,
            fields: [ContactsLegacy.Fields.Image, ContactsLegacy.Fields.PhoneNumbers, ContactsLegacy.Fields.Name],
            pageSize: 10,
          });
          for (const c of searchRes?.data || []) {
            const imgVal = c?.image?.base64 || c?.image?.uri || '';
            if (imgVal) {
              uriCandidate = imgVal;
              if (normPhone) contactsPhotoMapRef.current.set(normPhone, imgVal);
              contactsPhotoMapRef.current.set(cleanName.toLowerCase(), imgVal);
              break;
            }
          }
        }
      } catch (_e) {}
    }

    if (!uriCandidate) return '';
    const normReady = normalizeAvatarDataUri(uriCandidate);
    if (normReady.startsWith('data:image/')) return normReady;

    try {
      const b64 = await FileSystem.readAsStringAsync(uriCandidate, {
        encoding: FileSystem.EncodingType.Base64,
      });
      if (!b64 || b64.length > 600000) return '';
      return `data:image/jpeg;base64,${b64}`;
    } catch (_e) {
      return '';
    }
  }, []);

  const prepareAvatarForPayload = useCallback(async (payload) => {
    const appKey = String(payload.app || 'messages').toLowerCase();
    const comp = String(
      payload.compartmentTitle || payload.groupName || payload.sender || payload.senderEmail || ''
    )
      .trim()
      .toLowerCase();
    if (!comp) return { avatarUri: '', outboundAvatar: '' };
    const cacheKey = `${appKey}|${comp}`;
    const prev = avatarCacheRef.current.get(cacheKey);
    let incoming = normalizeAvatarDataUri(
      payload.avatarBase64 ||
        payload.avatarUri ||
        payload.largeIcon ||
        payload.iconLarge ||
        payload.icon ||
        payload.bigPicture ||
        ''
    );

    if (!incoming && !prev?.uri) {
      incoming = await resolveContactPhotoFromAddressBook(
        payload.compartmentTitle || payload.sender || '',
        payload.number || payload.sender || ''
      );
    }

    if (incoming && (!prev || prev.uri !== incoming)) {
      avatarCacheRef.current.set(cacheKey, { uri: incoming, sentToPc: true });
      if (avatarCacheRef.current.size > MAX_AVATAR_CACHE) {
        const firstKey = avatarCacheRef.current.keys().next().value;
        if (firstKey) avatarCacheRef.current.delete(firstKey);
      }
      const obj = {};
      for (const [k, v] of avatarCacheRef.current.entries()) obj[k] = v;
      AsyncStorage.setItem(AVATAR_CACHE_STORAGE_KEY, JSON.stringify(obj)).catch(() => {});
      return { avatarUri: incoming, outboundAvatar: incoming };
    }

    if (prev && prev.uri) {
      if (!prev.sentToPc) {
        avatarCacheRef.current.set(cacheKey, { uri: prev.uri, sentToPc: true });
        const obj = {};
        for (const [k, v] of avatarCacheRef.current.entries()) obj[k] = v;
        AsyncStorage.setItem(AVATAR_CACHE_STORAGE_KEY, JSON.stringify(obj)).catch(() => {});
        return { avatarUri: prev.uri, outboundAvatar: prev.uri };
      }
      return { avatarUri: prev.uri, outboundAvatar: '' };
    }
    return { avatarUri: '', outboundAvatar: '' };
  }, [resolveContactPhotoFromAddressBook]);

  const dispatchPayload = useCallback(
    async (payload) => {
      if (!payload || !isAccessEnabledRef.current) return false;
      const now = Date.now();
      let outboundPayload = payload;

      if (payload.action === 'NOTI_EVENT') {
        const contentDedup = checkNotiDedupRef.current
          ? await checkNotiDedupRef.current(payload)
          : await localDedupCacheRef.current.checkAndRecord(payload, now);
        if (!contentDedup.accepted) {
          return true;
        }
        const dedupRes = checkAndRecordNotiFingerprint({ ...payload, dedupKey: contentDedup.dedupKey });
        const { avatarUri, outboundAvatar } = await prepareAvatarForPayload(payload);
        const enrichedForUi = {
          ...payload,
          fingerprint: dedupRes.fp,
          baseKey: dedupRes.baseKey,
          dedupKey: contentDedup.dedupKey,
          sourceTimestamp: dedupRes.sourceTs,
          avatarUri,
        };
        outboundPayload = {
          ...payload,
          fingerprint: dedupRes.fp,
          dedupKey: contentDedup.dedupKey,
          _dedupChecked: true,
          sourceTimestamp: dedupRes.sourceTs,
          avatarBase64: outboundAvatar,
        };

        persistNotificationItem(enrichedForUi);
        const senderBadge = payload.senderEmail
          ? `${payload.sender} <${payload.senderEmail}>`
          : payload.compartmentTitle || payload.sender || 'Alert';
        setLatestCommsAlert({
          id: payload.id || `noti_${now}`,
          kind: 'NOTI',
          title: `${String(payload.app || 'MSG').toUpperCase()} • ${senderBadge}`,
          body: payload.subject && payload.app === 'gmail'
            ? `${payload.subject}: ${payload.body || ''}`
            : payload.body || payload.title || 'New incoming message',
        });
      } else if (payload.action === 'NOTI_DELETED_ON_PHONE') {
        setNotiGroups((prev) => {
          const appB = prev[payload.app] || {};
          const key = payload.compartmentTitle || payload.sender;
          if (!appB[key] || !Array.isArray(appB[key].items) || !appB[key].items[0]) return prev;
          const next = {
            ...prev,
            [payload.app]: {
              ...appB,
              [key]: {
                ...appB[key],
                items: [{ ...appB[key].items[0], deletedOnPhone: true }, ...appB[key].items.slice(1)],
              },
            },
          };
          AsyncStorage.setItem(NOTI_GROUPS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
          return next;
        });
      } else if (payload.action === 'CALL_EVENT') {
        persistContactCall(payload);
        setLatestCommsAlert({
          id: payload.id || `call_${now}`,
          kind: 'CALL',
          title: `${payload.savedName || payload.number || 'Caller'}`,
          body: payload.callSummary?.tldr || `${payload.registeredName || payload.number || 'Voice Line'} (${payload.duration || '00m 00s'})`.trim(),
        });
      }

      // Background / locked-screen guarantee: persist immediately to @sad_offline_event_queue without waiting for React UI renders
      const isBg = AppState.currentState !== 'active';
      if (isBg) {
        await enqueueOfflineStructuredEvent(outboundPayload);
        if (isConnectedRef.current && sendActionRef.current) {
          sendActionRef.current(outboundPayload);
        }
        return true;
      }

      if (isConnectedRef.current && sendActionRef.current) {
        const ok = sendActionRef.current(outboundPayload);
        if (ok) return true;
      }

      // Queue full structured event into @sad_offline_event_queue while disconnected
      await enqueueOfflineStructuredEvent(outboundPayload);
      return false;
    },
    [checkAndRecordNotiFingerprint, enqueueOfflineStructuredEvent, persistContactCall, persistNotificationItem, prepareAvatarForPayload]
  );

  useEffect(() => {
    if (!isConnected || !isAccessEnabled) return;
    flushOfflineQueue();
    if (offlineQueueCount <= 0) return;
    const retryTimer = setInterval(() => {
      flushOfflineQueue();
    }, 3000);
    return () => clearInterval(retryTimer);
  }, [isConnected, isAccessEnabled, offlineQueueCount, flushOfflineQueue]);

  // Live 1s duration ticker during OFFHOOK active call
  useEffect(() => {
    if (!callSession.active || !callSession.connectedAt) return;
    const timer = setInterval(() => {
      setCallSession((prev) => {
        if (!prev.active || !prev.connectedAt) return prev;
        const dur = formatDurationMMSS(Date.now() - prev.connectedAt, false);
        if (dur === prev.duration) return prev;
        return { ...prev, duration: dur };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [callSession.active, callSession.connectedAt]);

  const refreshContactsIndex = useCallback(async () => {
    try {
      const perm = await Contacts.requestPermissionsAsync();
      if (!perm?.granted) return;
      const map = new Map();
      const nameMap = new Map();
      const photoMap = new Map();

      const indexContactEntry = (displayName, phones = [], photoVal = '') => {
        const cleanName = String(displayName || '').trim();
        if (!cleanName) return;
        const nameKey = normalizeContactNameKey(cleanName);
        if (photoVal) {
          photoMap.set(cleanName.toLowerCase(), photoVal);
        }
        let firstPhone = '';
        for (const p of Array.isArray(phones) ? phones : []) {
          const rawNum = String(p?.number || p?.digits || p || '').trim();
          const norm = normalizePhone10(rawNum);
          if (norm.length >= 7) {
            if (!firstPhone) firstPhone = rawNum;
            map.set(norm, cleanName);
            if (photoVal) photoMap.set(norm, photoVal);
          }
        }
        if (nameKey && !nameMap.has(nameKey)) {
          nameMap.set(nameKey, { displayName: cleanName, number: firstPhone });
        } else if (nameKey && firstPhone && !nameMap.get(nameKey)?.number) {
          nameMap.set(nameKey, { displayName: cleanName, number: firstPhone });
        }
      };

      // Primary Expo Contacts lookup via Contacts.getContactsAsync (Name + PhoneNumbers)
      if (typeof Contacts?.getContactsAsync === 'function') {
        try {
          const modernRes = await Contacts.getContactsAsync({
            fields: [Contacts.Fields.Name, Contacts.Fields.PhoneNumbers, Contacts.Fields.Image],
            pageSize: 1000,
          });
          for (const c of modernRes?.data || []) {
            const displayName = String(
              c.name || [c.firstName, c.lastName].filter(Boolean).join(' ')
            ).trim();
            const photoVal = c?.image?.base64 || c?.image?.uri || '';
            indexContactEntry(displayName, c.phoneNumbers, photoVal);
          }
        } catch (_modernErr) {}
      }

      // Secondary Expo Contacts Legacy lookup via getContactsAsync
      if (map.size === 0 && typeof ContactsLegacy?.getContactsAsync === 'function') {
        try {
          const legacyRes = await ContactsLegacy.getContactsAsync({
            fields: [ContactsLegacy.Fields.Image, ContactsLegacy.Fields.PhoneNumbers, ContactsLegacy.Fields.Name],
            pageSize: 1000,
          });
          for (const c of legacyRes?.data || []) {
            const displayName = String(
              c.name || [c.firstName, c.lastName].filter(Boolean).join(' ')
            ).trim();
            const photoVal = c?.image?.base64 || c?.image?.uri || '';
            indexContactEntry(displayName, c.phoneNumbers, photoVal);
          }
        } catch (_legacyErr) {}
      }

      // Tertiary Expo Contacts v58 Contact.getAllDetails lookup
      if (map.size === 0 && Contacts.Contact && typeof Contacts.Contact.getAllDetails === 'function') {
        const fields = [
          Contacts.ContactField.FULL_NAME,
          Contacts.ContactField.GIVEN_NAME,
          Contacts.ContactField.FAMILY_NAME,
          Contacts.ContactField.PHONES,
          Contacts.ContactField.IMAGE,
        ];
        const details = await Contacts.Contact.getAllDetails(fields, { limit: 1000 });
        for (const c of details || []) {
          const displayName =
            c.fullName || [c.givenName, c.familyName].filter(Boolean).join(' ').trim();
          const photoVal = typeof c.image === 'string' ? c.image : '';
          indexContactEntry(displayName, c.phones, photoVal);
        }
      }

      if (map.size > 0) {
        contactsMapRef.current = map;
      }
      if (nameMap.size > 0) {
        contactsByNameMapRef.current = nameMap;
      }
      if (photoMap.size > 0) {
        contactsPhotoMapRef.current = photoMap;
      }
    } catch (_e) {}
  }, []);

  const resolveCallIdentity = useCallback((ev = {}) => {
    const recentDialerHint =
      latestDialerHintRef.current && Date.now() - latestDialerHintRef.current.ts < 45000
        ? latestDialerHintRef.current
        : null;

    let rawNumber = String(
      ev.number ||
        ev.phoneNumber ||
        extractPhoneNumber(ev.registeredName || '') ||
        extractPhoneNumber(ev.savedName || '') ||
        recentDialerHint?.number ||
        ''
    ).trim();
    const norm10 = normalizePhone10(rawNumber);

    const rawSaved = String(ev.savedName || ev.callerName || '').trim();
    const cleanRegCandidate = String(ev.registeredName || '').trim();
    const validRegFromEv =
      !isGenericCallLabel(cleanRegCandidate) &&
      normalizePhone10(cleanRegCandidate) !== norm10
        ? cleanRegCandidate
        : '';

    const cachedHint =
      (norm10 && callerIdCacheRef.current.get(norm10)) ||
      recentDialerHint;

    const hintReg =
      cachedHint?.registeredName &&
      !isGenericCallLabel(cachedHint.registeredName) &&
      normalizePhone10(cachedHint.registeredName) !== norm10
        ? cachedHint.registeredName
        : '';

    const phonebookMatch = lookupSavedContactMatch(
      contactsMapRef.current,
      contactsByNameMapRef.current,
      {
        number: rawNumber,
        nameCandidates: [rawSaved, validRegFromEv, hintReg, cachedHint?.savedName || ''],
      }
    );

    const contactName = phonebookMatch?.displayName || '';
    const effectiveNumber = rawNumber || phonebookMatch?.number || cachedHint?.number || '';
    const registeredName = hintReg || validRegFromEv || '';
    const isWhatsAppNamed = ev.callSource === 'WHATSAPP_CALL' && Boolean(ev.isDetectedByName);
    const nonGenericRawSaved = !isGenericCallLabel(rawSaved) ? rawSaved : '';

    const isUnsaved = contactName
      ? false
      : isWhatsAppNamed
      ? Boolean(norm10 && (!nonGenericRawSaved || normalizePhone10(nonGenericRawSaved) === norm10))
      : ev.isUnsaved !== false;

    // Resolve saved contact name ("Mummy") -> dialer/WhatsApp name -> actual phone number -> "Private Number" ONLY when both missing
    let savedName = contactName;
    if (!savedName && nonGenericRawSaved && normalizePhone10(nonGenericRawSaved) !== norm10) {
      savedName = nonGenericRawSaved;
    }
    if (!savedName && registeredName) {
      savedName = registeredName;
    }
    if (!savedName && effectiveNumber) {
      savedName = effectiveNumber;
    }
    if (!savedName && nonGenericRawSaved) {
      savedName = nonGenericRawSaved;
    }
    if (!savedName) {
      savedName = 'Private Number';
    }

    return {
      number: effectiveNumber,
      savedName,
      callerName: savedName,
      registeredName,
      isUnsaved,
    };
  }, []);

  const toggleActiveSpeaker = useCallback(() => {
    setActiveSpeaker((prev) => (prev === 'ME' ? 'CALLER' : 'ME'));
  }, []);

  const recordCallSpeechTurn = useCallback(
    (speakerOverride, text, source = 'MIC') => {
      if (!isAccessEnabledRef.current) return;
      const clean = String(text || '').trim();
      if (!clean) return;
      const cur = activeCallBgRef.current.active ? activeCallBgRef.current : callSessionRef.current;
      const isBg = AppState.currentState !== 'active';

      if (!cur.active) {
        if (source === 'LIVE_CAPTION' && isBg) {
          enqueueOfflineStructuredEvent({
            id: makeEventId('cap'),
            action: 'NOTI_EVENT',
            app: 'messages',
            sender: 'Live Caption',
            subject: 'Background Live Caption',
            body: clean,
            timestamp: Date.now(),
          });
        }
        return;
      }

      const resolvedSender =
        speakerOverride === 'ME' || speakerOverride === 'Ammar' || speakerOverride === 'YOU'
          ? 'ME'
          : speakerOverride === 'CALLER'
          ? 'CALLER'
          : activeSpeakerRef.current;

      const label = resolvedSender === 'ME' ? 'YOU' : cur.savedName || 'Caller';
      const existingChat = Array.isArray(cur.callChat) ? cur.callChat : [];
      const prevLast = existingChat[existingChat.length - 1];
      if (prevLast && prevLast.sender === resolvedSender && prevLast.text === clean) return;

      const nextTurn = {
        id: makeEventId('turn'),
        sender: resolvedSender,
        speaker: resolvedSender === 'ME' ? 'Ammar' : label,
        text: clean,
        source,
        timestamp: Date.now(),
      };
      // Keep active call transcript durable inside @sad_active_call_session only (never duplicate OFFHOOK rows into @sad_offline_event_queue)
      activeCallBgRef.current = { ...cur, callChat: updatedChat };
      if (cur.startTimeMs || cur.connectedAt) {
        AsyncStorage.setItem(ACTIVE_CALL_SESSION_KEY, JSON.stringify(activeCallBgRef.current)).catch(() => {});
      }

      setCallSession((prev) => {
        if (!prev.active) return prev;
        const last = prev.callChat[prev.callChat.length - 1];
        if (last && last.sender === resolvedSender && last.text === clean) return prev;
        return { ...prev, callChat: [...prev.callChat, nextTurn] };
      });
    },
    [enqueueOfflineStructuredEvent]
  );

  const finalizeActiveCall = useCallback(
    async (overrideDurationSec = null, callTypeOverride = null, standaloneMeta = null) => {
      let cur = activeCallBgRef.current.active ? activeCallBgRef.current : callSessionRef.current;
      if (!cur.active) {
        try {
          const rawStored = await AsyncStorage.getItem(ACTIVE_CALL_SESSION_KEY);
          if (rawStored) {
            const parsedStored = JSON.parse(rawStored);
            if (parsedStored && parsedStored.active && (parsedStored.startTimeMs || parsedStored.connectedAt)) {
              cur = parsedStored;
            }
          }
        } catch (_e) {}
      }
      if (!cur.active && !standaloneMeta) return;

      const base = cur.active
        ? cur
        : {
            callId: makeEventId('call'),
            callType: standaloneMeta.callType || 'MISSED',
            callSource: standaloneMeta.callSource || 'SIM_CALL',
            callMedia: standaloneMeta.callMedia || 'VOICE',
            connectedAt: null,
            startTimeMs: null,
            phoneNumber: standaloneMeta.number || '',
            number: standaloneMeta.number || '',
            isUnsaved: Boolean(standaloneMeta.isUnsaved),
            savedName: standaloneMeta.savedName || standaloneMeta.number || 'Private Number',
            registeredName: standaloneMeta.registeredName || '',
            callChat: [],
          };

      const startMs = Number(
        base.startTimeMs ||
          base.connectedAt ||
          (finalType !== 'MISSED' ? base.ringStartMs : 0) ||
          0
      );
      const finalType = callTypeOverride || base.callType || 'INCOMING';
      const finalState = finalType === 'MISSED' ? 'MISSED' : 'IDLE';
      let durationSec = 0;
      if (finalType !== 'MISSED') {
        const computedSec = startMs > 0 ? Math.max(1, Math.round((Date.now() - startMs) / 1000)) : 0;
        const overrideSec = typeof overrideDurationSec === 'number' ? Math.max(0, Math.round(overrideDurationSec)) : 0;
        durationSec = Math.max(computedSec, overrideSec);
      }
      const durationStr = formatDurationMMSS(durationSec, true);
      const chatList = Array.isArray(base.callChat) ? base.callChat : [];
      const summary = summarizeCallTranscript(chatList, base.savedName || 'Caller', durationStr);
      const sessionCallId = base.callId || makeEventId('call');

      const finalRecord = {
        id: sessionCallId,
        callId: sessionCallId,
        type: 'CALL_ENDED',
        action: 'CALL_ENDED',
        callState: finalState,
        callType: finalType,
        direction: finalType,
        callSource: base.callSource || 'SIM_CALL',
        callMedia: base.callMedia || 'VOICE',
        callerName: base.savedName || base.number || 'Private Number',
        savedName: base.savedName || base.number || 'Private Number',
        registeredName: base.registeredName || '',
        number: base.number || base.phoneNumber || '',
        isUnsaved: Boolean(base.isUnsaved),
        startTimeMs: startMs || Date.now(),
        durationSec,
        duration: durationStr,
        turns: chatList,
        chatTranscript: chatList,
        callChat: chatList,
        callSummary: summary,
        timestamp: Date.now(),
      };

      setLastCallSummaryRecord(finalRecord);
      setActiveSpeaker('ME');
      callStartedEmittedRef.current = '';
      activeCallBgRef.current = { active: false, callChat: [] };
      AsyncStorage.removeItem(ACTIVE_CALL_SESSION_KEY).catch(() => {});
      setCallSession({
        active: false,
        callId: '',
        callState: 'IDLE',
        callType: 'INCOMING',
        callSource: 'SIM_CALL',
        callMedia: 'VOICE',
        connectedAt: null,
        startTimeMs: null,
        phoneNumber: '',
        number: '',
        isUnsaved: false,
        savedName: 'Unknown',
        registeredName: '',
        duration: '00m 00s',
        callChat: [],
      });

      persistContactCall(finalRecord);
      setLatestCommsAlert({
        id: sessionCallId,
        kind: 'CALL',
        title: `${finalRecord.savedName || finalRecord.number || 'Caller'}`,
        body: summary?.tldr || `${finalRecord.callType} (${durationStr})`,
      });

      if (isConnectedRef.current && sendActionRef.current && isAccessEnabledRef.current) {
        const sent = sendActionRef.current({
          ...finalRecord,
          action: 'CALL_ENDED',
          type: 'CALL_ENDED',
        });
        if (sent) return;
      }

      if (isAccessEnabledRef.current) {
        await enqueueOfflineStructuredEvent(finalRecord, { upsertById: true });
      }
    },
    [enqueueOfflineStructuredEvent, persistContactCall]
  );

  // Privacy cut-off resets active memory session & listeners while keeping @sad_offline_event_queue until PC ack
  useEffect(() => {
      if (!isAccessEnabled) {
        setLatestCommsAlert(null);
        activeCallBgRef.current = { active: false, callChat: [] };
        setCallSession({
        active: false,
        callId: '',
        callState: 'IDLE',
        callType: 'INCOMING',
        callSource: 'SIM_CALL',
        callMedia: 'VOICE',
        connectedAt: null,
        phoneNumber: '',
        number: '',
        isUnsaved: false,
        savedName: 'Unknown',
        registeredName: '',
        duration: '00m 00s',
        callChat: [],
      });
      lastNotiDedupRef.current.clear();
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

  useEffect(() => {
    if (!isAccessEnabled) return;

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

    const handleCallerIdHint = (hint) => {
      if (!mounted || !hint || !isAccessEnabledRef.current) return;
      const hintNumber = String(hint.number || '').trim();
      const hintName = String(hint.registeredName || '').trim();
      const hintCallType = String(hint.callTypeHint || '').trim();
      if (!hintNumber && !hintName && !hintCallType) return;

      const hintMatch = lookupSavedContactMatch(
        contactsMapRef.current,
        contactsByNameMapRef.current,
        { number: hintNumber, nameCandidates: [hintName] }
      );
      const savedFromContacts = hintMatch?.displayName || '';
      const resolvedHintNumber = hintNumber || hintMatch?.number || '';

      const entry = {
        number: resolvedHintNumber,
        registeredName: hintName || savedFromContacts,
        savedName: savedFromContacts || hintName,
        callTypeHint: hintCallType,
        ts: Date.now(),
      };
      const resolvedNorm = normalizePhone10(resolvedHintNumber);
      if (resolvedNorm) {
        callerIdCacheRef.current.set(resolvedNorm, entry);
      }
      latestDialerHintRef.current = entry;

      const cur = activeCallBgRef.current.active ? activeCallBgRef.current : callSessionRef.current;
      if (cur.active) {
        const resolvedUnsaved = savedFromContacts ? false : cur.isUnsaved;
        const nextNumber = cur.number || resolvedHintNumber;
        const nextSaved = savedFromContacts
          ? savedFromContacts
          : resolvedUnsaved
          ? (nextNumber || hintName || cur.savedName)
          : (cur.savedName && cur.savedName !== 'Private Number' ? cur.savedName : hintName || nextNumber || cur.savedName);
        const nextReg = (hintName && !isGenericCallLabel(hintName) && normalizePhone10(hintName) !== normalizePhone10(nextNumber))
          ? hintName
          : cur.registeredName;
        const nextType = hintCallType || cur.callType || 'INCOMING';
        activeCallBgRef.current = {
          ...cur,
          callType: nextType,
          number: nextNumber,
          phoneNumber: nextNumber || cur.phoneNumber,
          isUnsaved: resolvedUnsaved,
          registeredName: nextReg,
          savedName: nextSaved || cur.savedName,
        };
        setCallSession((prev) =>
          prev.active
            ? {
                ...prev,
                callType: nextType,
                number: nextNumber,
                phoneNumber: nextNumber || prev.phoneNumber,
                isUnsaved: resolvedUnsaved,
                registeredName: nextReg,
                savedName: nextSaved || prev.savedName,
              }
            : prev
        );
        if (activeCallBgRef.current.startTimeMs) {
          AsyncStorage.setItem(ACTIVE_CALL_SESSION_KEY, JSON.stringify(activeCallBgRef.current)).catch(() => {});
        }
      } else if (hintCallType === 'OUTGOING') {
        handleCallNativeOrSynthetic({
          status: 'OFFHOOK',
          callType: 'OUTGOING',
          callSource: 'SIM_CALL',
          savedName: savedFromContacts || hintName || resolvedHintNumber || 'Private Number',
          number: resolvedHintNumber,
          registeredName: savedFromContacts ? '' : hintName,
          isUnsaved: !savedFromContacts,
        });
      }
    };

    const handleCallNativeOrSynthetic = (ev) => {
      if (!mounted || !ev || !isAccessEnabledRef.current) return;
      const status = String(ev.status || '').toUpperCase();
      const callSource = ev.callSource === 'WHATSAPP_CALL' ? 'WHATSAPP_CALL' : 'SIM_CALL';
      const callMedia = ev.callMedia === 'VIDEO' ? 'VIDEO' : 'VOICE';
      const identity = resolveCallIdentity({ ...ev, callSource });

      if (status === 'RINGING' || status === 'OFFHOOK') {
        const cur = activeCallBgRef.current.active ? activeCallBgRef.current : callSessionRef.current;
        const callId = (cur.active && cur.callId) ? cur.callId : makeEventId(callSource === 'WHATSAPP_CALL' ? 'wacall' : 'call');
        const nextCallType = ev.callType || (cur.active ? cur.callType : 'INCOMING');
        // Lock startTimeMs ONCE when transitioning into OFFHOOK / Ongoing Call; NEVER overwrite on notification ticks
        const existingStartMs = Number(cur.active ? (cur.startTimeMs || cur.connectedAt || 0) : 0);
        const nextConnectedAt =
          status === 'OFFHOOK'
            ? (existingStartMs > 0 ? existingStartMs : Date.now())
            : (existingStartMs > 0 ? existingStartMs : null);
        const nextDuration = nextConnectedAt
          ? formatDurationMMSS(Math.max(0, Date.now() - nextConnectedAt), false)
          : (cur.active ? cur.duration || '00m 00s' : '00m 00s');
        const nextChat = cur.active ? cur.callChat : [];

        const nextSessionObj = {
          active: true,
          callId,
          callState: status,
          callType: nextCallType,
          callSource,
          callMedia,
          ringStartMs: cur.active && cur.ringStartMs ? cur.ringStartMs : Date.now(),
          connectedAt: nextConnectedAt,
          startTimeMs: nextConnectedAt,
          phoneNumber: identity.number || identity.registeredName,
          number: identity.number,
          isUnsaved: identity.isUnsaved,
          savedName: identity.savedName,
          registeredName: identity.registeredName,
          duration: nextDuration,
          callChat: nextChat,
        };
        activeCallBgRef.current = nextSessionObj;
        setCallSession(nextSessionObj);

        if (nextConnectedAt) {
          AsyncStorage.setItem(ACTIVE_CALL_SESSION_KEY, JSON.stringify(nextSessionObj)).catch(() => {});
        }
        // Only emit CALL_STARTED live to PC when OFFHOOK/active starts; NEVER queue RINGING/OFFHOOK into @sad_offline_event_queue
        if (status === 'OFFHOOK' && nextConnectedAt && callStartedEmittedRef.current !== callId && isConnectedRef.current && sendActionRef.current) {
          callStartedEmittedRef.current = callId;
          sendActionRef.current({
            type: 'CALL_STARTED',
            action: 'CALL_STARTED',
            callId,
            callerName: identity.savedName,
            savedName: identity.savedName,
            registeredName: identity.registeredName,
            number: identity.number,
            callSource,
            callMedia,
            direction: nextCallType,
            isUnsaved: identity.isUnsaved,
            startTimeMs: nextConnectedAt,
          });
        }
      } else if (status === 'ENDED' || status === 'IDLE' || status === 'MISSED') {
        finalizeActiveCall(
          typeof ev.durationSec === 'number' ? ev.durationSec : null,
          ev.callType || (status === 'MISSED' ? 'MISSED' : null),
          {
            callType: ev.callType || (status === 'MISSED' ? 'MISSED' : 'INCOMING'),
            callSource,
            callMedia,
            savedName: identity.savedName,
            registeredName: identity.registeredName,
            number: identity.number,
            isUnsaved: identity.isUnsaved,
          }
        );
      }
    };

    const routeMappedPayload = (payload) => {
      if (!payload) return;
      if (payload.action === 'LIVE_CAPTION_TEXT') {
        const now = Date.now();
        if (
          lastCaptionTextRef.current.text !== payload.text ||
          now - lastCaptionTextRef.current.ts > 2500
        ) {
          lastCaptionTextRef.current = { text: payload.text, ts: now };
          recordCallSpeechTurn('CALLER', payload.text, 'LIVE_CAPTION');
        }
        return;
      }
      if (payload.action === 'CALLER_ID_HINT') {
        handleCallerIdHint(payload);
        return;
      }
      if (payload.action === 'WA_CALL_STATE') {
        handleCallNativeOrSynthetic({
          status: payload.status,
          callType: payload.callType,
          callSource: 'WHATSAPP_CALL',
          callMedia: payload.callMedia,
          savedName: payload.callerName,
          number: payload.number,
          registeredName: payload.registeredName,
          isDetectedByName: payload.isDetectedByName,
          durationSec: payload.status === 'MISSED' ? 0 : null,
        });
        return;
      }
      dispatchPayload(payload);
    };

    const nativeSubs = [];
    if (nativeModule) {
      const emitter = new NativeEventEmitter(nativeModule);

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_NOTI', (ev) => {
          if (!mounted || !isAccessEnabledRef.current || Date.now() < discardUntilRef.current) return;
          const items = mapRawNotificationToPayloads(ev, false);
          for (const item of items) {
            routeMappedPayload(item);
          }
        })
      );

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_NOTI_REMOVED', (ev) => {
          if (!mounted || !isAccessEnabledRef.current || Date.now() < discardUntilRef.current) return;
          const items = mapRawNotificationToPayloads(ev, true);
          for (const item of items) {
            routeMappedPayload(item);
          }
        })
      );

      nativeSubs.push(
        emitter.addListener('SAD_NATIVE_CALL', (ev) => {
          if (Date.now() < discardUntilRef.current) return;
          handleCallNativeOrSynthetic(ev);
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
      const mapped = mapExpoNotificationToPayload(notification);
      if (mapped?.action === 'LIVE_CAPTION_TEXT') {
        recordCallSpeechTurn('CALLER', mapped.text, 'LIVE_CAPTION');
        return;
      }
      routeMappedPayload(mapped);
    });

    const notiResponseSub = Notifications.addNotificationResponseReceivedListener((response) => {
      if (!mounted) return;
      const payload = mapExpoNotificationToPayload(response?.notification);
      if (payload && payload.action !== 'LIVE_CAPTION_TEXT') {
        routeMappedPayload(payload);
      }
    });

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') {
        // Keep background listeners & active call state running; zero teardown
        return;
      }
      if (nextState === 'active') {
        refreshContactsIndex();
        checkNativeNotificationAccess();
        readOfflineQueue().then((list) => setOfflineQueueCount(list.length));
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

    const internalSub = DeviceEventEmitter.addListener('SAD_COMMS_EVENT', (ev) => {
      if (!mounted || !ev) return;
      if (ev.type === 'NATIVE_CALL_SIM') {
        handleCallNativeOrSynthetic(ev);
      } else if (ev.packageName) {
        const items = mapRawNotificationToPayloads(ev, false);
        for (const item of items) routeMappedPayload(item);
      } else {
        routeMappedPayload(ev);
      }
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
    finalizeActiveCall,
    flushOfflineQueue,
    recordCallSpeechTurn,
    refreshContactsIndex,
    resolveCallIdentity,
  ]);

  const saveContactLabel = useCallback(
    (contactKey, number, newName) => {
      const cleanName = String(newName || '').trim();
      if (!cleanName) return false;
      setCallContacts((prev) => {
        const next = renameCallContactGroup(prev, contactKey, number, cleanName);
        AsyncStorage.setItem(CALL_CONTACTS_STORAGE_KEY, JSON.stringify(next)).catch(() => {});
        return next;
      });
      const norm = normalizePhone10(number || contactKey);
      setCallSession((prev) => {
        if (!prev.active) return prev;
        if ((norm && normalizePhone10(prev.number || prev.phoneNumber) === norm) || prev.savedName === contactKey) {
          return { ...prev, savedName: cleanName, isUnsaved: false };
        }
        return prev;
      });
      setLastCallSummaryRecord((prev) => {
        if (!prev) return prev;
        if ((norm && normalizePhone10(prev.number || prev.phoneNumber) === norm) || prev.savedName === contactKey) {
          return { ...prev, savedName: cleanName, isUnsaved: false };
        }
        return prev;
      });
      if (isConnectedRef.current && sendActionRef.current) {
        sendActionRef.current({
          action: 'SAVE_CALLER_NAME',
          callKey: contactKey,
          number: number || '',
          name: cleanName,
        });
      }
      return true;
    },
    []
  );

  const clearLocalCommsState = useCallback(async () => {
    inFlightBatchIdsRef.current = [];
    lastNotiDedupRef.current.clear();
    seenFingerprintsRef.current.clear();
    seenBaseTsRef.current.clear();
    if (clearNotiDedupCacheRef.current) {
      clearNotiDedupCacheRef.current().catch(() => {});
    } else if (localDedupCacheRef.current) {
      localDedupCacheRef.current.clear().catch(() => {});
    }
    setOfflineQueueCount(0);
    setCallContacts([]);
    setNotiGroups({ whatsapp: {}, gmail: {}, messages: {} });
    setLastCallSummaryRecord(null);
    setLatestCommsAlert(null);
    setActiveSpeaker('ME');
    activeCallBgRef.current = { active: false, callChat: [] };
    setCallSession({
      active: false,
      callId: '',
      callState: 'IDLE',
      callType: 'INCOMING',
      callSource: 'SIM_CALL',
      callMedia: 'VOICE',
      connectedAt: null,
      phoneNumber: '',
      number: '',
      isUnsaved: false,
      savedName: 'Unknown',
      registeredName: '',
      duration: '00m 00s',
      callChat: [],
    });
    try {
      await AsyncStorage.multiRemove([
        OFFLINE_EVENT_QUEUE_KEY,
        CALL_CONTACTS_STORAGE_KEY,
        NOTI_GROUPS_STORAGE_KEY,
        SEEN_NOTI_FINGERPRINTS_KEY,
        NOTI_CONTENT_CACHE_KEY,
      ]);
    } catch (_e) {}
  }, []);

  const appendPostCallSummaryTurn = useCallback(
    (text, source = 'RECAP') => {
      const clean = String(text || '').trim();
      if (!clean) return false;
      setLastCallSummaryRecord((prev) => {
        if (!prev) return prev;
        const prevChat = Array.isArray(prev.callChat) ? prev.callChat : [];
        const nextTurn = {
          id: makeEventId('recap'),
          sender: 'ME',
          speaker: 'YOU',
          text: clean,
          source,
          timestamp: Date.now(),
        };
        const updatedChat = [...prevChat, nextTurn];
        const nextSummary = summarizeCallTranscript(
          updatedChat,
          prev.savedName || prev.callerName || prev.number || 'Caller',
          prev.duration || '00m 00s'
        );
        const updatedRecord = {
          ...prev,
          turns: updatedChat,
          chatTranscript: updatedChat,
          callChat: updatedChat,
          callSummary: nextSummary,
          timestamp: Date.now(),
        };
        persistContactCall(updatedRecord);
        dispatchPayload(updatedRecord);
        return updatedRecord;
      });
      return true;
    },
    [dispatchPayload, persistContactCall]
  );

  const isCallActiveSync = useCallback(
    () => Boolean(activeCallBgRef.current?.active || callSessionRef.current?.active),
    []
  );

  const [gmailFetchStatus, setGmailFetchStatus] = useState({ loading: false, error: '' });

  const requestFullEmailFetch = useCallback(
    ({ compartmentTitle = '', sender = '', senderEmail = '', subject = '', itemId = '' } = {}) => {
      if (!isAccessEnabledRef.current || !isConnectedRef.current || !sendActionRef.current) {
        setGmailFetchStatus({ loading: false, error: 'Connect to PC Command Center to load full email.' });
        return false;
      }
      setGmailFetchStatus({ loading: true, error: '' });
      const sent = sendActionRef.current({
        action: 'FETCH_FULL_EMAIL',
        compartmentTitle,
        sender,
        senderEmail,
        subject,
        itemId,
      });
      if (!sent) {
        setGmailFetchStatus({ loading: false, error: 'Unable to send fetch request to PC.' });
      }
      return sent;
    },
    []
  );

  const handlePcServerMessage = useCallback((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'FULL_EMAIL_RESULT') {
      setGmailFetchStatus({
        loading: false,
        error: msg.ok ? '' : String(msg.error || 'Email fetch failed'),
      });
      if (msg.ok && msg.fullBody) {
        persistNotificationItem({
          id: msg.itemId || msg.id || undefined,
          app: 'gmail',
          sender: msg.senderName || msg.sender || msg.compartmentTitle || 'Gmail Sender',
          senderEmail: msg.senderEmail || '',
          compartmentTitle: msg.compartmentTitle || msg.senderName || msg.sender || 'Gmail Sender',
          subject: msg.subject || '',
          to: msg.to || '',
          body: msg.preview || msg.fullBody,
          fullBody: msg.fullBody,
          imapSynced: true,
          timestamp: msg.timestamp || Date.now(),
          sourceTimestamp: msg.timestamp || Date.now(),
        });
      }
      return;
    }
    if (msg.type === 'COMMS_STATE' && msg.notis?.gmail) {
      setNotiGroups((prev) => {
        const remoteGmail = msg.notis.gmail || {};
        const nextGmail = { ...(prev.gmail || {}) };
        let changed = false;
        for (const [k, g] of Object.entries(remoteGmail)) {
          if (!g || !Array.isArray(g.items)) continue;
          const prevGrp = nextGmail[k];
          if (!prevGrp) {
            nextGmail[k] = g;
            changed = true;
          } else {
            const byId = new Map((prevGrp.items || []).map((it) => [it.id, it]));
            for (const rItem of g.items) {
              const cur = byId.get(rItem.id);
              if (rItem.fullBody && (!cur || !cur.imapSynced || cur.fullBody !== rItem.fullBody)) {
                byId.set(rItem.id, { ...(cur || {}), ...rItem });
                changed = true;
              }
            }
            if (changed) {
              const merged = Array.from(byId.values()).sort(
                (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
              );
              nextGmail[k] = {
                ...prevGrp,
                senderEmail: g.senderEmail || prevGrp.senderEmail || '',
                avatarUri: g.avatarUri || prevGrp.avatarUri || '',
                items: merged,
              };
            }
          }
        }
        if (!changed) return prev;
        const nextRoot = { ...prev, gmail: nextGmail };
        AsyncStorage.setItem(NOTI_GROUPS_STORAGE_KEY, JSON.stringify(nextRoot)).catch(() => {});
        return nextRoot;
      });
    }
  }, [persistNotificationItem]);

  const clearCommsAlert = useCallback(() => setLatestCommsAlert(null), []);
  const dismissCallSummary = useCallback(() => setLastCallSummaryRecord(null), []);

  return {
    hasNativeCommsModule,
    notificationAccessEnabled,
    openNotificationAccessSettings,
    latestCommsAlert,
    clearCommsAlert,
    clearLocalCommsState,
    callSession,
    isCallActiveSync,
    lastCallSummaryRecord,
    callContacts,
    notiGroups,
    gmailFetchStatus,
    requestFullEmailFetch,
    handlePcServerMessage,
    saveContactLabel,
    activeSpeaker,
    toggleActiveSpeaker,
    recordCallSpeechTurn,
    appendPostCallSummaryTurn,
    finalizeActiveCall,
    dismissCallSummary,
    offlineQueueCount,
    flushOfflineQueue,
    handleSyncAck,
  };
}
