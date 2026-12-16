import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';
import {
  computeNotiDedupKey,
  createNotiDedupCache,
  NOTI_CONTENT_CACHE_KEY,
} from '../utils/commsParser';

const PERMANENT_TAILSCALE_WSS = 'wss://ammar.tail8d2fbb.ts.net/ws';
const PERMANENT_TAILSCALE_HTTPS = 'https://ammar.tail8d2fbb.ts.net';

const HIGH_FREQ_ACTIONS = new Set(['CURSOR', 'AIR_MOUSE_MOVE', 'MOUSE', 'MOUSE_MOVE', 'SCROLL']);
const TAILSCALE_WS_URL_KEY = '@sad_tailscale_ws_url';
const LAST_WS_URL_KEY = '@sad_last_ws_url';
const NTFY_POLL_URL = 'https://ntfy.sh/sad_ammar_bridge_8765/json?poll=1';
const WS_HANDSHAKE_TIMEOUT_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 15000;
const HTTPS_POLL_INTERVAL_MS = 1000;

export function isTailscaleIp(host) {
  const cleanHost = String(host || '')
    .replace(/^(?:wss?|https?):\/\//i, '')
    .split('/')[0]
    .split(':')[0]
    .trim();
  return /^100\.(?:\d{1,3}\.){2}\d{1,3}$/.test(cleanHost);
}

function isEncryptedWssUrl(url) {
  return /^wss:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?(\/.*)?$/i.test(String(url || '').trim());
}

function isCleartextOrLanUrl(url) {
  const clean = String(url || '').trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith('ws://') || clean.startsWith('http://')) return true;
  const host = clean.replace(/^(?:wss?|https?):\/\//i, '').split('/')[0].split(':')[0];
  return (
    isTailscaleIp(host) ||
    host === '127.0.0.1' ||
    host === 'localhost' ||
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  );
}

/**
 * Normalizes entered/pasted bridge URLs:
 * - Converts https:// -> wss:// and ensures encrypted Tailscale Serve *.ts.net URLs use /ws
 * - Rejects or upgrades cleartext local/100.* IPs back to PERMANENT_TAILSCALE_WSS unless explicitly wss://
 */
export function sanitizeWsUrl(raw) {
  let compact = String(raw || '').replace(/\s+/g, '');
  if (!compact) return PERMANENT_TAILSCALE_WSS;

  compact = compact
    .replace(/^https:\/+/i, 'wss://')
    .replace(/^http:\/+/i, 'ws://')
    .replace(/^wss:\/+/i, 'wss://')
    .replace(/^ws:\/+/i, 'ws://')
    .replace(/\/+$/, '');

  if (/^ws:\/\//i.test(compact)) {
    return PERMANENT_TAILSCALE_WSS;
  }

  if (!/^wss:\/\//i.test(compact)) {
    if (isCleartextOrLanUrl(compact)) {
      return PERMANENT_TAILSCALE_WSS;
    }
    compact = `wss://${compact}`;
  }

  if (/^wss:\/\/[a-zA-Z0-9._-]+(?::\d+)?$/i.test(compact)) {
    compact = `${compact}/ws`;
  }
  return compact;
}

export function isValidWsUrl(url) {
  return isEncryptedWssUrl(url);
}

export function deriveHttpsBaseUrl(rawUrl) {
  const clean = String(rawUrl || '').replace(/\s+/g, '').replace(/\/+$/, '');
  if (!clean) return PERMANENT_TAILSCALE_HTTPS;
  if (isCleartextOrLanUrl(clean)) return PERMANENT_TAILSCALE_HTTPS;
  const noScheme = clean.replace(/^(?:wss?|https?):\/\//i, '');
  const hostPort = noScheme.split('/')[0];
  if (!hostPort) return PERMANENT_TAILSCALE_HTTPS;
  return `https://${hostPort}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 2400) {
  let timer = null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  if (controller) {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch (_e) {}
    }, timeoutMs);
  }
  try {
    return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function parseNtfyDiscoveryText(text) {
  const empty = { tailscaleWss: '', tailscaleHttps: '' };
  if (!text || typeof text !== 'string') return empty;
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const evt = JSON.parse(lines[i]);
      if (evt && evt.event && evt.event !== 'message') continue;
      const msgRaw = String(evt?.message ?? '').trim();
      if (!msgRaw) continue;

      if (msgRaw.startsWith('{')) {
        try {
          const info = JSON.parse(msgRaw);
          const rawWss = String(info?.tailscale_wss || info?.tunnel_url || '').trim();
          const cleanWss = rawWss ? rawWss.replace(/^https:\/+/i, 'wss://').replace(/\/+$/, '') : '';
          const finalWss = cleanWss && isEncryptedWssUrl(cleanWss) ? sanitizeWsUrl(cleanWss) : '';
          const rawHttps = String(info?.tailscale_https || '').trim();
          const finalHttps = rawHttps.startsWith('https://')
            ? rawHttps.replace(/\/+$/, '')
            : finalWss
            ? deriveHttpsBaseUrl(finalWss)
            : '';
          if (finalWss || finalHttps) {
            return { tailscaleWss: finalWss, tailscaleHttps: finalHttps };
          }
        } catch (_innerErr) {}
      }

      const urlMatch = msgRaw.match(/(?:wss|https):\/\/[^\s"'<>]+/i);
      if (urlMatch && urlMatch[0]) {
        const clean = sanitizeWsUrl(urlMatch[0]);
        if (isEncryptedWssUrl(clean)) {
          return { tailscaleWss: clean, tailscaleHttps: deriveHttpsBaseUrl(clean) };
        }
      }
    } catch (_parseErr) {}
  }
  return empty;
}

async function fetchLatestNtfyDiscovery(timeoutMs = 1600) {
  try {
    const res = await fetchWithTimeout(
      NTFY_POLL_URL,
      { headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' } },
      timeoutMs
    );
    if (!res || !res.ok) return { tailscaleWss: '', tailscaleHttps: '' };
    const text = await res.text();
    return parseNtfyDiscoveryText(text);
  } catch (_err) {
    return { tailscaleWss: '', tailscaleHttps: '' };
  }
}

function buildPriorityWsUrls(currentCleanUrl, discovery = {}) {
  const ordered = [];
  const seen = new Set();
  const pushWss = (u) => {
    const clean = sanitizeWsUrl(u);
    if (!isEncryptedWssUrl(clean) || seen.has(clean)) return;
    seen.add(clean);
    ordered.push(clean);
  };

  // Try permanent encrypted Tailscale Serve endpoint FIRST
  pushWss(PERMANENT_TAILSCALE_WSS);
  if (currentCleanUrl && isEncryptedWssUrl(currentCleanUrl)) pushWss(currentCleanUrl);
  if (discovery?.tailscaleWss && isEncryptedWssUrl(discovery.tailscaleWss)) {
    pushWss(discovery.tailscaleWss);
  }
  return ordered;
}

function buildHttpsFallbackBases(currentCleanUrl, discovery = {}) {
  const ordered = [];
  const seen = new Set();
  const pushHttps = (u) => {
    const base = deriveHttpsBaseUrl(u);
    if (!base || !base.startsWith('https://') || seen.has(base)) return;
    seen.add(base);
    ordered.push(base);
  };

  pushHttps(PERMANENT_TAILSCALE_HTTPS);
  if (currentCleanUrl) pushHttps(currentCleanUrl);
  if (discovery?.tailscaleHttps) pushHttps(discovery.tailscaleHttps);
  return ordered;
}

/**
 * Encrypted Tailscale Serve Bridge Client (wss://ammar.tail8d2fbb.ts.net/ws + HTTPS_BRIDGE fallback):
 * - Always defaults to PERMANENT_TAILSCALE_WSS and migrates away any cleartext ws://100.* / 192.168.* cached values
 * - Auto-connects on mount and on [CONNECT] tap; tries WSS first with 2000ms cutoff, then locks LIVE [HTTPS]
 * - Sends 15000ms {"type": "PING"} keepalive; strictly empty [] unmount lifecycle so UI re-renders never disconnect
 */
export function usePcBridge({
  isAccessEnabled = false,
  accessChangeSeq = 0,
  onConnected,
  onMessage,
  onUsersList,
  onSensitivityUpdate,
  onVoiceResult,
  onSyncAck,
  onStateCleared,
} = {}) {
  const [address, setAddress] = useState(PERMANENT_TAILSCALE_WSS);
  const [status, setStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
  const [transportMode, setTransportMode] = useState('NONE'); // 'NONE' | 'WS' | 'HTTPS'
  const [latencyMs, setLatencyMs] = useState(null);
  const [lastPayload, setLastPayload] = useState(null);

  const wsRef = useRef(null);
  const probeSocketsRef = useRef([]);
  const transportModeRef = useRef('NONE');
  const httpsBaseUrlRef = useRef('');
  const httpsSeqRef = useRef(0);
  const httpsFailCountRef = useRef(0);
  const httpsCursorInFlightRef = useRef(false);
  const lastHttpsCursorAtRef = useRef(0);

  const shouldConnectRef = useRef(true);
  const isScanningRef = useRef(false);
  const scanTokenRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const heartbeatTimerRef = useRef(null);
  const httpsPollTimerRef = useRef(null);
  const connectTimeoutRef = useRef(null);
  const addressRef = useRef(PERMANENT_TAILSCALE_WSS);
  const attemptRef = useRef(0);
  const openConnectionRef = useRef(null);
  const clearTimersRef = useRef(null);
  const closeTransportOnlyRef = useRef(null);
  const pendingQueueRef = useRef([]);
  const isAccessEnabledRef = useRef(Boolean(isAccessEnabled));
  isAccessEnabledRef.current = Boolean(isAccessEnabled);
  const lastHandledSeqRef = useRef(0);
  const lastPayloadRef = useRef(null);
  const lastPayloadUiAtRef = useRef(0);
  const manualDisconnectRef = useRef(false);
  const userEditedAddressRef = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  const lastPongAtRef = useRef(0);
  const wakeProbeTimerRef = useRef(null);
  const notiDedupCacheRef = useRef(null);
  if (!notiDedupCacheRef.current) {
    notiDedupCacheRef.current = createNotiDedupCache({
      storage: AsyncStorage,
      storageKey: NOTI_CONTENT_CACHE_KEY,
    });
  }

  const checkNotiDedup = useCallback(
    (payload) => notiDedupCacheRef.current.checkAndRecord(payload),
    []
  );

  const clearNotiDedupCache = useCallback(
    () => notiDedupCacheRef.current.clear(),
    []
  );

  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onUsersListRef = useRef(onUsersList);
  onUsersListRef.current = onUsersList;
  const onSensitivityRef = useRef(onSensitivityUpdate);
  onSensitivityRef.current = onSensitivityUpdate;
  const onVoiceResultRef = useRef(onVoiceResult);
  onVoiceResultRef.current = onVoiceResult;
  const onSyncAckRef = useRef(onSyncAck);
  onSyncAckRef.current = onSyncAck;
  const onStateClearedRef = useRef(onStateCleared);
  onStateClearedRef.current = onStateCleared;

  const handleServerEvent = useCallback((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (onMessageRef.current) onMessageRef.current(msg);
    if (msg.type === 'PONG') {
      lastPongAtRef.current = Date.now();
      if (wakeProbeTimerRef.current) {
        clearTimeout(wakeProbeTimerRef.current);
        wakeProbeTimerRef.current = null;
      }
      const pingTs = typeof msg.ts === 'number' ? msg.ts : msg.t;
      if (typeof pingTs === 'number') {
        setLatencyMs(Math.max(1, Date.now() - pingTs));
      }
    } else if (msg.type === 'USERS_LIST' && Array.isArray(msg.users)) {
      if (onUsersListRef.current) onUsersListRef.current(msg.users);
    } else if (msg.type === 'SENSITIVITY_UPDATE' && typeof msg.value === 'number') {
      if (onSensitivityRef.current) onSensitivityRef.current(msg.value);
    } else if (msg.type === 'VOICE_COMMAND_RESULT') {
      if (onVoiceResultRef.current) onVoiceResultRef.current(msg);
    } else if (msg.type === 'SYNC_ACK') {
      if (onSyncAckRef.current) onSyncAckRef.current(msg);
    } else if (msg.type === 'STATE_CLEARED') {
      if (onStateClearedRef.current) onStateClearedRef.current(msg);
    }
  }, []);

  const clearTimers = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (httpsPollTimerRef.current) {
      clearInterval(httpsPollTimerRef.current);
      httpsPollTimerRef.current = null;
    }
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
    }
    if (wakeProbeTimerRef.current) {
      clearTimeout(wakeProbeTimerRef.current);
      wakeProbeTimerRef.current = null;
    }
  }, []);
  clearTimersRef.current = clearTimers;

  const closeProbesOnly = useCallback((exceptSock = null) => {
    if (probeSocketsRef.current.length > 0) {
      for (const sock of probeSocketsRef.current) {
        if (sock === exceptSock) continue;
        try {
          sock.onopen = null;
          sock.onclose = null;
          sock.onerror = null;
          sock.onmessage = null;
          sock.close();
        } catch (_err) {}
      }
      probeSocketsRef.current = exceptSock ? [exceptSock] : [];
    }
  }, []);

  const closeTransportOnly = useCallback(() => {
    scanTokenRef.current += 1;
    isScanningRef.current = false;
    transportModeRef.current = 'NONE';
    httpsBaseUrlRef.current = '';
    setTransportMode('NONE');
    closeProbesOnly(null);
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.onmessage = null;
        wsRef.current.close();
      } catch (_err) {}
      wsRef.current = null;
    }
  }, [closeProbesOnly]);
  closeTransportOnlyRef.current = closeTransportOnly;

  const scheduleReconnect = useCallback(() => {
    if (!shouldConnectRef.current) return;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    attemptRef.current += 1;
    reconnectTimerRef.current = setTimeout(() => {
      if (shouldConnectRef.current && openConnectionRef.current) {
        openConnectionRef.current();
      }
    }, 2400);
  }, []);

  const postHttpCommand = useCallback(
    async (payload) => {
      const base = httpsBaseUrlRef.current;
      if (!base || transportModeRef.current !== 'HTTPS') return false;
      const timeoutMs =
        payload?.type === 'BATCH_SYNC' || payload?.action === 'BATCH_SYNC' ? 7000 : 3000;
      try {
        const res = await fetchWithTimeout(
          `${base}/api/cmd`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          timeoutMs
        );
        if (!res || !res.ok) return false;
        const data = await res.json();
        if (data && Array.isArray(data.replies)) {
          for (const r of data.replies) handleServerEvent(r);
        }
        return true;
      } catch (_err) {
        return false;
      }
    },
    [handleServerEvent]
  );

  const flushPendingQueue = useCallback(() => {
    if (!isAccessEnabledRef.current || pendingQueueRef.current.length === 0) return;
    const queued = [...pendingQueueRef.current];
    pendingQueueRef.current = [];
    if (transportModeRef.current === 'WS' && wsRef.current?.readyState === WebSocket.OPEN) {
      for (const item of queued) {
        try {
          wsRef.current.send(JSON.stringify(item));
        } catch (_e) {}
      }
    } else if (transportModeRef.current === 'HTTPS') {
      for (const item of queued) {
        postHttpCommand(item);
      }
    }
  }, [postHttpCommand]);

  const activateWinnerSocket = useCallback(
    (sock, winningUrl) => {
      clearTimers();
      scanTokenRef.current += 1;
      isScanningRef.current = false;
      closeProbesOnly(sock);
      probeSocketsRef.current = [];
      wsRef.current = sock;
      transportModeRef.current = 'WS';
      httpsBaseUrlRef.current = '';
      attemptRef.current = 0;

      const finalWss = winningUrl && isEncryptedWssUrl(winningUrl) ? winningUrl : PERMANENT_TAILSCALE_WSS;
      addressRef.current = finalWss;
      userEditedAddressRef.current = false;
      setAddress(finalWss);
      AsyncStorage.setItem(TAILSCALE_WS_URL_KEY, finalWss).catch(() => {});
      AsyncStorage.setItem(LAST_WS_URL_KEY, finalWss).catch(() => {});

      setTransportMode('WS');
      setStatus('connected');

      sock.onmessage = (event) => {
        if (wsRef.current !== sock) return;
        try {
          const msg = JSON.parse(event.data);
          handleServerEvent(msg);
        } catch (_err) {}
      };

      sock.onerror = () => {};

      sock.onclose = () => {
        if (wsRef.current !== sock) return;
        wsRef.current = null;
        transportModeRef.current = 'NONE';
        setTransportMode('NONE');
        clearTimers();
        setLatencyMs(null);
        if (shouldConnectRef.current) {
          setStatus('reconnecting');
          scheduleReconnect();
        } else {
          setStatus('disconnected');
        }
      };

      flushPendingQueue();
      if (onConnectedRef.current && isAccessEnabledRef.current) {
        onConnectedRef.current();
      }

      const sendPing = () => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          try {
            wsRef.current.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
          } catch (_e) {}
        }
      };
      sendPing();
      heartbeatTimerRef.current = setInterval(sendPing, HEARTBEAT_INTERVAL_MS);
    },
    [clearTimers, closeProbesOnly, flushPendingQueue, handleServerEvent, scheduleReconnect]
  );

  const activateHttpsBridge = useCallback(
    (baseUrl, initialSeq = 0, initialLatency = null) => {
      clearTimers();
      scanTokenRef.current += 1;
      isScanningRef.current = false;
      closeProbesOnly(null);
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch (_e) {}
        wsRef.current = null;
      }

      transportModeRef.current = 'HTTPS';
      httpsBaseUrlRef.current = baseUrl || PERMANENT_TAILSCALE_HTTPS;
      httpsSeqRef.current = initialSeq;
      httpsFailCountRef.current = 0;
      attemptRef.current = 0;

      const displayWss = sanitizeWsUrl(httpsBaseUrlRef.current);
      addressRef.current = displayWss;
      userEditedAddressRef.current = false;
      setAddress(displayWss);
      AsyncStorage.setItem(TAILSCALE_WS_URL_KEY, displayWss).catch(() => {});
      AsyncStorage.setItem(LAST_WS_URL_KEY, displayWss).catch(() => {});

      if (initialLatency !== null) setLatencyMs(initialLatency);
      setTransportMode('HTTPS');
      setStatus('connected');

      flushPendingQueue();
      postHttpCommand({ action: 'GET_USERS' });
      if (onConnectedRef.current && isAccessEnabledRef.current) {
        onConnectedRef.current();
      }

      heartbeatTimerRef.current = setInterval(() => {
        if (transportModeRef.current === 'HTTPS' && shouldConnectRef.current) {
          postHttpCommand({ type: 'PING', ts: Date.now() });
        }
      }, HEARTBEAT_INTERVAL_MS);

      httpsPollTimerRef.current = setInterval(async () => {
        if (transportModeRef.current !== 'HTTPS' || !httpsBaseUrlRef.current || !shouldConnectRef.current) {
          return;
        }
        const t0 = Date.now();
        try {
          const res = await fetchWithTimeout(
            `${httpsBaseUrlRef.current}/api/state?since=${httpsSeqRef.current}`,
            {},
            2200
          );
          if (!res || !res.ok) throw new Error('HTTPS state poll failed');
          const data = await res.json();
          httpsFailCountRef.current = 0;
          setLatencyMs(Math.max(1, Date.now() - t0));

          if (typeof data?.seq === 'number' && data.seq > httpsSeqRef.current) {
            httpsSeqRef.current = data.seq;
          }
          if (Array.isArray(data?.events)) {
            for (const evt of data.events) {
              if (evt?.payload) handleServerEvent(evt.payload);
            }
          }
        } catch (_err) {
          httpsFailCountRef.current += 1;
          if (httpsFailCountRef.current >= 4) {
            clearTimers();
            transportModeRef.current = 'NONE';
            httpsBaseUrlRef.current = '';
            setTransportMode('NONE');
            setLatencyMs(null);
            if (shouldConnectRef.current) {
              setStatus('reconnecting');
              scheduleReconnect();
            } else {
              setStatus('disconnected');
            }
          }
        }
      }, HTTPS_POLL_INTERVAL_MS);
    },
    [clearTimers, closeProbesOnly, flushPendingQueue, handleServerEvent, postHttpCommand, scheduleReconnect]
  );

  const probeBatchAsync = useCallback(
    (urls, timeoutMs, token) =>
      new Promise((resolve) => {
        if (scanTokenRef.current !== token || !shouldConnectRef.current || !urls.length) {
          resolve(null);
          return;
        }

        let finished = false;
        let remaining = urls.length;
        const batchSockets = [];

        const finishBatch = (winner) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          for (const s of batchSockets) {
            if (!winner || s !== winner.sock) {
              try {
                s.onopen = null;
                s.onclose = null;
                s.onerror = null;
                s.onmessage = null;
                s.close();
              } catch (_e) {}
            }
          }
          probeSocketsRef.current = winner ? [winner.sock] : [];
          resolve(winner);
        };

        const timer = setTimeout(() => finishBatch(null), timeoutMs);

        for (const url of urls) {
          let sock;
          try {
            sock = new WebSocket(url);
          } catch (_err) {
            remaining -= 1;
            if (remaining <= 0) finishBatch(null);
            continue;
          }
          batchSockets.push(sock);
          probeSocketsRef.current.push(sock);

          sock.onopen = () => {
            if (finished || scanTokenRef.current !== token || !shouldConnectRef.current) {
              try {
                sock.close();
              } catch (_e) {}
              return;
            }
            finishBatch({ sock, url });
          };

          const handleFail = () => {
            remaining -= 1;
            if (!finished && remaining <= 0) {
              finishBatch(null);
            }
          };

          sock.onerror = () => {};
          sock.onclose = handleFail;
        }

        if (batchSockets.length === 0) {
          finishBatch(null);
        }
      }),
    []
  );

  const probeHttpsFallbacksAsync = useCallback(async (bases, token) => {
    if (!bases.length) return null;
    try {
      const checks = bases.map(async (base) => {
        const t0 = Date.now();
        const res = await fetchWithTimeout(`${base}/api/state?since=0`, {}, 2500);
        if (!res || !res.ok) throw new Error('bad status');
        const data = await res.json();
        if (!data || !data.ok) throw new Error('not sad');
        if (scanTokenRef.current !== token || !shouldConnectRef.current) {
          throw new Error('stale');
        }
        return { base, seq: data.seq || 0, latency: Math.max(1, Date.now() - t0) };
      });

      return await new Promise((resolve) => {
        let pending = checks.length;
        let done = false;
        for (const p of checks) {
          p.then((winner) => {
            if (!done) {
              done = true;
              resolve(winner);
            }
          }).catch(() => {
            pending -= 1;
            if (!done && pending <= 0) resolve(null);
          });
        }
      });
    } catch (_e) {
      return null;
    }
  }, []);

  const updateAddress = useCallback((nextVal) => {
    userEditedAddressRef.current = true;
    const raw = String(nextVal || '').replace(/\s+/g, '');
    const normalized = raw
      .replace(/^https:\/+/i, 'wss://')
      .replace(/^http:\/+/i, 'ws://');
    addressRef.current = normalized;
    setAddress(normalized);
  }, []);

  const openConnection = useCallback(async () => {
    if (
      (transportModeRef.current === 'WS' && wsRef.current?.readyState === WebSocket.OPEN) ||
      (transportModeRef.current === 'HTTPS' && Boolean(httpsBaseUrlRef.current))
    ) {
      return;
    }

    clearTimers();
    closeTransportOnly();

    const myToken = scanTokenRef.current;
    isScanningRef.current = true;
    setStatus(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    // Enforce encrypted WSS URL (never allow cleartext ws://100.* or ws://192.168.* to block Android)
    const entered = String(addressRef.current || '').trim();
    const cleanUrl = isCleartextOrLanUrl(entered) || !isEncryptedWssUrl(entered)
      ? PERMANENT_TAILSCALE_WSS
      : sanitizeWsUrl(entered);

    if (cleanUrl !== addressRef.current) {
      addressRef.current = cleanUrl;
      setAddress(cleanUrl);
    }

    // Optional encrypted Tailscale Serve discovery check (never overwrites with cleartext ws://)
    const discovery = await fetchLatestNtfyDiscovery();
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    const wsCandidates = buildPriorityWsUrls(cleanUrl, discovery);

    // 1. Try wss://ammar.tail8d2fbb.ts.net/ws FIRST for up to 2000ms
    const wsWinner = await probeBatchAsync(wsCandidates, WS_HANDSHAKE_TIMEOUT_MS, myToken);
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (wsWinner) {
      activateWinnerSocket(wsWinner.sock, wsWinner.url);
      return;
    }

    // 2. If WSS takes > 2000ms, switch straight to LIVE [HTTPS] on https://ammar.tail8d2fbb.ts.net
    const httpsBases = buildHttpsFallbackBases(cleanUrl, discovery);
    const httpsWinner = await probeHttpsFallbacksAsync(httpsBases, myToken);
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (httpsWinner) {
      activateHttpsBridge(httpsWinner.base, httpsWinner.seq, httpsWinner.latency);
      return;
    }

    isScanningRef.current = false;
    if (scanTokenRef.current === myToken && shouldConnectRef.current) {
      setStatus('reconnecting');
      scheduleReconnect();
    } else if (scanTokenRef.current === myToken) {
      setStatus('disconnected');
    }
  }, [
    activateHttpsBridge,
    activateWinnerSocket,
    clearTimers,
    closeTransportOnly,
    probeBatchAsync,
    probeHttpsFallbacksAsync,
    scheduleReconnect,
  ]);

  openConnectionRef.current = openConnection;

  const connect = useCallback(() => {
    manualDisconnectRef.current = false;
    shouldConnectRef.current = true;
    attemptRef.current = 0;
    openConnection();
  }, [openConnection]);

  const disconnect = useCallback(() => {
    manualDisconnectRef.current = true;
    shouldConnectRef.current = false;
    attemptRef.current = 0;
    clearTimers();
    closeTransportOnly();
    setLatencyMs(null);
    setStatus('disconnected');
  }, [clearTimers, closeTransportOnly]);

  const toggleConnection = useCallback(() => {
    if (status === 'connected') {
      disconnect();
    } else {
      connect();
    }
  }, [status, connect, disconnect]);

  const sendRaw = useCallback(
    (payload) => {
      if (transportModeRef.current === 'WS') {
        const sock = wsRef.current;
        if (sock && sock.readyState === WebSocket.OPEN) {
          try {
            sock.send(JSON.stringify(payload));
            return true;
          } catch (_err) {
            return false;
          }
        }
        return false;
      }

      if (transportModeRef.current === 'HTTPS' && httpsBaseUrlRef.current) {
        if (HIGH_FREQ_ACTIONS.has(payload.action)) {
          const now = Date.now();
          if (httpsCursorInFlightRef.current || now - lastHttpsCursorAtRef.current < 25) {
            return true;
          }
          lastHttpsCursorAtRef.current = now;
          httpsCursorInFlightRef.current = true;
          postHttpCommand(payload).finally(() => {
            httpsCursorInFlightRef.current = false;
          });
          return true;
        }
        postHttpCommand(payload);
        return true;
      }

      return false;
    },
    [postHttpCommand]
  );

  const sendAction = useCallback(
    (payload, options = {}) => {
      if (!isAccessEnabledRef.current || !payload) {
        return false;
      }

      let wirePayload = payload;
      const actUpper = String(payload.action || payload.type || '').toUpperCase();
      if (actUpper === 'NOTI_EVENT' || actUpper === 'NOTIF_SYNC') {
        if (payload._dedupChecked) {
          const { _dedupChecked, ...rest } = payload;
          wirePayload = rest.dedupKey ? rest : { ...rest, dedupKey: computeNotiDedupKey(rest) };
        } else {
          const res = notiDedupCacheRef.current.checkAndRecordSync(payload);
          if (!res.accepted) {
            return false;
          }
          wirePayload = { ...payload, dedupKey: res.dedupKey };
        }
      } else if (actUpper === 'BATCH_SYNC' && Array.isArray(payload.events)) {
        const filteredEvents = notiDedupCacheRef.current.filterBatchEventsSync(payload.events);
        if (filteredEvents.length === 0) {
          return false;
        }
        wirePayload = { ...payload, events: filteredEvents };
      }

      const stamped = { ...wirePayload, ts: Date.now() };
      lastPayloadRef.current = stamped;

      if (!HIGH_FREQ_ACTIONS.has(wirePayload.action)) {
        const now = Date.now();
        if (now - lastPayloadUiAtRef.current >= 220) {
          lastPayloadUiAtRef.current = now;
          setLastPayload(stamped);
        }
      }

      if (sendRaw(wirePayload)) {
        return true;
      }
      if (options.queueIfDisconnected && !HIGH_FREQ_ACTIONS.has(wirePayload.action)) {
        pendingQueueRef.current = [...pendingQueueRef.current.slice(-6), wirePayload];
      }
      return false;
    },
    [sendRaw]
  );

  useEffect(() => {
    if (accessChangeSeq === 0 || accessChangeSeq === lastHandledSeqRef.current) {
      if (!isAccessEnabled) {
        pendingQueueRef.current = [];
      }
      return;
    }
    lastHandledSeqRef.current = accessChangeSeq;

    if (isAccessEnabled) {
      manualDisconnectRef.current = false;
      isAccessEnabledRef.current = true;
      const grantNotice = {
        action: 'GAZE_ALERT',
        title: 'PHONE ACCESS GRANTED',
        body: 'Live comms & sensor bridge active',
      };
      setLastPayload({ ...grantNotice, ts: Date.now() });
      sendRaw(grantNotice);
      if (statusRef.current === 'connected' && onConnectedRef.current) {
        onConnectedRef.current();
      }
    } else {
      pendingQueueRef.current = [];
      const lockNotice = {
        action: 'GAZE_ALERT',
        title: 'PRIVACY SHIELD ON',
        body: 'Phone access cut off by user',
      };
      setLastPayload({ ...lockNotice, ts: Date.now() });
      sendRaw(lockNotice);
      isAccessEnabledRef.current = false;
    }
  }, [accessChangeSeq, isAccessEnabled, sendRaw]);

  const syncUserToPc = useCallback(
    async (userProfile, options = { queueIfDisconnected: true }) => {
      if (!userProfile || !isAccessEnabledRef.current) return false;
      const [avatarPhoto, faceGlassesPhoto, faceBarePhoto, leftIndexPhoto, rightIndexPhoto] =
        await Promise.all([
          readPhotoUriAsDataUrl(userProfile.avatarPhoto),
          readPhotoUriAsDataUrl(userProfile.faceGlassesPhoto),
          readPhotoUriAsDataUrl(userProfile.faceBarePhoto),
          readPhotoUriAsDataUrl(userProfile.leftIndexPhoto),
          readPhotoUriAsDataUrl(userProfile.rightIndexPhoto),
        ]);

      return sendAction(
        {
          action: 'SYNC_USER',
          user: {
            id: userProfile.id,
            name: userProfile.name,
            role: userProfile.role || 'OPERATOR',
            avatarIcon: userProfile.avatarIcon || '⚡',
            avatarPhoto,
            faceGlassesPhoto,
            faceBarePhoto,
            leftIndexPhoto,
            rightIndexPhoto,
            permissions: userProfile.permissions || {
              airMouse: true,
              teleport: true,
              deskMute: true,
              admin: userProfile.role === 'SUPER_ADMIN',
            },
            createdAt: userProfile.createdAt,
          },
        },
        options
      );
    },
    [sendAction]
  );

  // Strictly empty [] lifecycle: hydrate @sad_noti_content_cache, overwrite cleartext AsyncStorage entries, auto-connect on mount
  useEffect(() => {
    let mounted = true;
    notiDedupCacheRef.current?.hydrate().catch(() => {});
    (async () => {
      try {
        const [savedTs, savedLast] = await Promise.all([
          AsyncStorage.getItem(TAILSCALE_WS_URL_KEY),
          AsyncStorage.getItem(LAST_WS_URL_KEY),
        ]);

        const needsOverwrite =
          !savedTs ||
          !savedLast ||
          isCleartextOrLanUrl(savedTs) ||
          isCleartextOrLanUrl(savedLast) ||
          !isEncryptedWssUrl(savedTs);

        if (needsOverwrite) {
          await Promise.all([
            AsyncStorage.setItem(TAILSCALE_WS_URL_KEY, PERMANENT_TAILSCALE_WSS),
            AsyncStorage.setItem(LAST_WS_URL_KEY, PERMANENT_TAILSCALE_WSS),
          ]);
          if (mounted) {
            addressRef.current = PERMANENT_TAILSCALE_WSS;
            setAddress(PERMANENT_TAILSCALE_WSS);
          }
        } else if (mounted && isEncryptedWssUrl(savedTs)) {
          addressRef.current = savedTs;
          setAddress(savedTs);
        }
      } catch (_e) {}

      if (mounted && !manualDisconnectRef.current) {
        shouldConnectRef.current = true;
        openConnectionRef.current && openConnectionRef.current();
      }
    })();

    // Keep WebSocket open across 'background' / 'inactive'; health-check & flush immediately on return to 'active'
    const appStateSub = AppState.addEventListener('change', async (nextState) => {
      if (!mounted) return;
      if (nextState === 'background' || nextState === 'inactive') {
        // Deliberately preserve WebSocket & active timers while screen is locked or app is backgrounded
        return;
      }
      if (nextState !== 'active' || manualDisconnectRef.current) return;

      shouldConnectRef.current = true;
      if (transportModeRef.current === 'WS') {
        const sock = wsRef.current;
        if (sock && sock.readyState === WebSocket.OPEN) {
          const pingAt = Date.now();
          try {
            sock.send(JSON.stringify({ type: 'PING', ts: pingAt }));
            flushPendingQueue();
            if (onConnectedRef.current && isAccessEnabledRef.current) {
              onConnectedRef.current();
            }
            if (wakeProbeTimerRef.current) clearTimeout(wakeProbeTimerRef.current);
            wakeProbeTimerRef.current = setTimeout(() => {
              wakeProbeTimerRef.current = null;
              if (mounted && !manualDisconnectRef.current && lastPongAtRef.current < pingAt) {
                openConnectionRef.current && openConnectionRef.current();
              }
            }, 1800);
          } catch (_e) {
            openConnectionRef.current && openConnectionRef.current();
          }
        } else if (!isScanningRef.current) {
          openConnectionRef.current && openConnectionRef.current();
        }
      } else if (transportModeRef.current === 'HTTPS') {
        const base = httpsBaseUrlRef.current || PERMANENT_TAILSCALE_HTTPS;
        try {
          const res = await fetchWithTimeout(`${base}/api/state?since=${httpsSeqRef.current}`, {}, 2000);
          if (res && res.ok) {
            flushPendingQueue();
            if (onConnectedRef.current && isAccessEnabledRef.current) {
              onConnectedRef.current();
            }
          } else {
            openConnectionRef.current && openConnectionRef.current();
          }
        } catch (_e) {
          openConnectionRef.current && openConnectionRef.current();
        }
      } else if (!isScanningRef.current) {
        openConnectionRef.current && openConnectionRef.current();
      }
    });

    return () => {
      mounted = false;
      shouldConnectRef.current = false;
      appStateSub.remove();
      if (clearTimersRef.current) clearTimersRef.current();
      if (closeTransportOnlyRef.current) closeTransportOnlyRef.current();
    };
  }, []);

  const clearAllOnPc = useCallback(async () => {
    pendingQueueRef.current = [];
    notiDedupCacheRef.current?.clear().catch(() => {});
    const payload = { type: 'CLEAR_ALL', action: 'CLEAR_ALL', ts: Date.now() };
    let sentWs = false;
    if (transportModeRef.current === 'WS' && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify(payload));
        sentWs = true;
      } catch (_e) {}
    }
    const baseHttps = httpsBaseUrlRef.current || PERMANENT_TAILSCALE_HTTPS;
    try {
      const res = await fetchWithTimeout(`${baseHttps}/api/clear`, { method: 'POST' }, 4500);
      if (res && res.ok) return true;
    } catch (_e) {}
    if (!sentWs && baseHttps !== PERMANENT_TAILSCALE_HTTPS) {
      try {
        const res = await fetchWithTimeout(`${PERMANENT_TAILSCALE_HTTPS}/api/clear`, { method: 'POST' }, 4500);
        if (res && res.ok) return true;
      } catch (_e) {}
    }
    return sentWs;
  }, [fetchWithTimeout]);

  return {
    address,
    setAddress: updateAddress,
    status,
    transportMode,
    isConnected: status === 'connected',
    latencyMs,
    lastPayload,
    lastPayloadRef,
    connect,
    disconnect,
    toggleConnection,
    send: sendAction,
    sendAction,
    clearAllOnPc,
    syncUserToPc,
    checkNotiDedup,
    clearNotiDedupCache,
  };
}
