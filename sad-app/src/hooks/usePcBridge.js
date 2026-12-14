import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_BRIDGE_ADDRESS } from '../constants/theme';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';

const HIGH_FREQ_ACTIONS = new Set(['CURSOR', 'SCROLL']);
const LAST_WS_URL_KEY = '@sad_last_ws_url';
const NTFY_POLL_URL = 'https://ntfy.sh/sad_ammar_bridge_8765/json?poll=1';
const FALLBACK_TUNNEL_URL = 'wss://5cba4e99ef1d82.app.lhr.life';
const PRIORITY_ANCHORS = [
  FALLBACK_TUNNEL_URL,
  'ws://127.0.0.1:8765',
  'ws://10.245.166.220:8765',
];
const SUBNET_BATCH_SIZE = 30;
const FIRST_BATCH_TIMEOUT_MS = 2800;
const BATCH_PROBE_TIMEOUT_MS = 450;
const HEARTBEAT_INTERVAL_MS = 15000;

export function sanitizeWsUrl(raw) {
  let compact = String(raw || '').replace(/\s+/g, '');
  if (!compact) return '';

  // Auto-convert https:// -> wss:// and http:// -> ws://
  compact = compact
    .replace(/^https:\/+/i, 'wss://')
    .replace(/^http:\/+/i, 'ws://')
    .replace(/^wss:\/+/i, 'wss://')
    .replace(/^ws:\/+/i, 'ws://');

  if (!/^wss?:\/\//i.test(compact)) {
    const looksLikeLocalIp = /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/.*)?$/i.test(compact) || /^localhost(?::\d+)?/i.test(compact);
    compact = `${looksLikeLocalIp ? 'ws' : 'wss'}://${compact}`;
  }

  return compact.replace(/\/+$/, '');
}

export function isValidWsUrl(url) {
  return /^wss?:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?(\/.*)?$/i.test(String(url || ''));
}

async function fetchLatestNtfyTunnelUrl(timeoutMs = 2200) {
  let timer = null;
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (controller) {
      timer = setTimeout(() => {
        try { controller.abort(); } catch (_e) {}
      }, timeoutMs);
    }
    const res = await fetch(NTFY_POLL_URL, controller ? { signal: controller.signal } : undefined);
    if (!res || !res.ok) return '';
    const text = await res.text();
    if (!text) return '';

    const lines = text.trim().split('\n').reverse();
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        if (evt && evt.event && evt.event !== 'message') continue;
        const msg = String(evt?.message || '').trim();
        const urlMatch = msg.match(/(?:wss?|https?):\/\/[^\s"'<>]+/i);
        if (urlMatch && urlMatch[0]) {
          const clean = sanitizeWsUrl(urlMatch[0]);
          if (isValidWsUrl(clean)) return clean;
        }
      } catch (_parseErr) {}
    }
  } catch (_err) {
  } finally {
    if (timer) clearTimeout(timer);
  }
  return '';
}

function buildDiscoveryUrls(currentCleanUrl, ntfyTunnelUrl = '') {
  const ordered = [];
  const seen = new Set();
  const pushUrl = (u) => {
    const clean = sanitizeWsUrl(u);
    if (isValidWsUrl(clean) && !seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
  };

  if (ntfyTunnelUrl) pushUrl(ntfyTunnelUrl);
  pushUrl(currentCleanUrl);
  for (const anchor of PRIORITY_ANCHORS) pushUrl(anchor);

  const pushSubnetRange = (prefix, maxHost = 254) => {
    for (let host = 1; host <= maxHost; host++) {
      pushUrl(`ws://${prefix}.${host}:8765`);
    }
  };

  pushSubnetRange('10.245.166', 254);

  const ipMatch = String(currentCleanUrl || '').match(/^ws:\/\/(\d+\.\d+\.\d+)\.\d+(?::\d+)?/i);
  if (ipMatch && ipMatch[1] && ipMatch[1] !== '10.245.166' && ipMatch[1] !== '127.0.0') {
    pushSubnetRange(ipMatch[1], 254);
  }

  return ordered;
}

/**
 * Rock-Solid WebSocket PC Bridge client (defaults to ws://127.0.0.1:8765, auto-probing 10.245.166.220 + subnet).
 * Uses wsRef + empty [] unmount effect so React state updates never tear down the active socket.
 */
export function usePcBridge({
  isAccessEnabled = false,
  accessChangeSeq = 0,
  onConnected,
  onMessage,
  onUsersList,
  onSensitivityUpdate,
  onVoiceResult,
} = {}) {
  const [address, setAddress] = useState(DEFAULT_BRIDGE_ADDRESS);
  const [status, setStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
  const [latencyMs, setLatencyMs] = useState(null);
  const [lastPayload, setLastPayload] = useState(null);

  const wsRef = useRef(null);
  const probeSocketsRef = useRef([]);
  const shouldConnectRef = useRef(false);
  const isScanningRef = useRef(false);
  const scanTokenRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const heartbeatTimerRef = useRef(null);
  const connectTimeoutRef = useRef(null);
  const addressRef = useRef(DEFAULT_BRIDGE_ADDRESS);
  const attemptRef = useRef(0);
  const openConnectionRef = useRef(null);
  const clearTimersRef = useRef(null);
  const closeSocketOnlyRef = useRef(null);
  const pendingQueueRef = useRef([]);
  const isAccessEnabledRef = useRef(Boolean(isAccessEnabled));
  isAccessEnabledRef.current = Boolean(isAccessEnabled);
  const lastHandledSeqRef = useRef(0);
  const lastPayloadRef = useRef(null);
  const lastPayloadUiAtRef = useRef(0);
  const manualDisconnectRef = useRef(false);
  const lastAttemptAtRef = useRef(0);
  const statusRef = useRef(status);
  statusRef.current = status;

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

  // Restore last working URL from AsyncStorage and pre-fetch latest ntfy WSS tunnel URL on mount
  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(LAST_WS_URL_KEY)
      .then((saved) => {
        if (!mounted || !saved) return;
        const clean = sanitizeWsUrl(saved);
        if (isValidWsUrl(clean)) {
          addressRef.current = clean;
          setAddress(clean);
        }
      })
      .catch(() => {});

    fetchLatestNtfyTunnelUrl()
      .then((tunnelUrl) => {
        if (!mounted || !tunnelUrl) return;
        addressRef.current = tunnelUrl;
        setAddress(tunnelUrl);
      })
      .catch(() => {});

    return () => {
      mounted = false;
    };
  }, []);

  const updateAddress = useCallback((nextVal) => {
    const raw = String(nextVal || '').replace(/\s+/g, '');
    const normalized = raw
      .replace(/^https:\/+/i, 'wss://')
      .replace(/^http:\/+/i, 'ws://');
    addressRef.current = normalized;
    setAddress(normalized);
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
    if (connectTimeoutRef.current) {
      clearTimeout(connectTimeoutRef.current);
      connectTimeoutRef.current = null;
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

  const closeSocketOnly = useCallback(() => {
    scanTokenRef.current += 1;
    isScanningRef.current = false;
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
  closeSocketOnlyRef.current = closeSocketOnly;

  const scheduleReconnect = useCallback(() => {
    if (!shouldConnectRef.current) return;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    attemptRef.current += 1;
    reconnectTimerRef.current = setTimeout(() => {
      if (shouldConnectRef.current && openConnectionRef.current) {
        openConnectionRef.current();
      }
    }, 2200);
  }, []);

  const activateWinnerSocket = useCallback(
    (sock, winningUrl) => {
      // Immediately clear all retry, discovery, and timeout timers on open
      clearTimers();
      scanTokenRef.current += 1;
      isScanningRef.current = false;
      closeProbesOnly(sock);
      probeSocketsRef.current = [];
      wsRef.current = sock;
      attemptRef.current = 0;

      if (winningUrl) {
        addressRef.current = winningUrl;
        setAddress(winningUrl);
        AsyncStorage.setItem(LAST_WS_URL_KEY, winningUrl).catch(() => {});
      }

      setStatus('connected');

      sock.onmessage = (event) => {
        if (wsRef.current !== sock) return;
        try {
          const msg = JSON.parse(event.data);
          if (!msg) return;
          if (onMessageRef.current) onMessageRef.current(msg);
          if (msg.type === 'PONG') {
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
          }
        } catch (_err) {}
      };

      sock.onerror = () => {};

      sock.onclose = () => {
        if (wsRef.current !== sock) return;
        wsRef.current = null;
        clearTimers();
        setLatencyMs(null);
        if (shouldConnectRef.current) {
          setStatus('reconnecting');
          scheduleReconnect();
        } else {
          setStatus('disconnected');
        }
      };

      if (pendingQueueRef.current.length > 0) {
        const queued = [...pendingQueueRef.current];
        pendingQueueRef.current = [];
        if (isAccessEnabledRef.current) {
          for (const item of queued) {
            try {
              sock.send(JSON.stringify(item));
            } catch (_e) {}
          }
        }
      }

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
    [clearTimers, closeProbesOnly, scheduleReconnect]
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

  const openConnection = useCallback(async () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      return;
    }
    clearTimers();
    closeSocketOnly();
    lastAttemptAtRef.current = Date.now();

    const myToken = scanTokenRef.current;
    isScanningRef.current = true;
    setStatus(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    // Poll ntfy.sh for the latest published wss:// tunnel URL on every connect attempt
    const ntfyTunnelUrl = await fetchLatestNtfyTunnelUrl();
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (ntfyTunnelUrl && ntfyTunnelUrl !== addressRef.current) {
      addressRef.current = ntfyTunnelUrl;
      setAddress(ntfyTunnelUrl);
    }

    const cleanUrl = sanitizeWsUrl(addressRef.current);
    const allCandidates = buildDiscoveryUrls(cleanUrl, ntfyTunnelUrl);

    // Simultaneously probe ntfy tunnel URL, entered URL, fallback wss://, 127.0.0.1:8765, and LAN batches
    for (let i = 0; i < allCandidates.length; i += SUBNET_BATCH_SIZE) {
      if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;
      const chunk = allCandidates.slice(i, i + SUBNET_BATCH_SIZE);
      const timeoutMs = i === 0 ? FIRST_BATCH_TIMEOUT_MS : BATCH_PROBE_TIMEOUT_MS;
      const found = await probeBatchAsync(chunk, timeoutMs, myToken);
      if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

      if (found) {
        activateWinnerSocket(found.sock, found.url);
        return;
      }
    }

    isScanningRef.current = false;
    if (scanTokenRef.current === myToken && shouldConnectRef.current) {
      setStatus('reconnecting');
      scheduleReconnect();
    } else if (scanTokenRef.current === myToken) {
      setStatus('disconnected');
    }
  }, [activateWinnerSocket, clearTimers, closeSocketOnly, probeBatchAsync, scheduleReconnect]);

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
    closeSocketOnly();
    setLatencyMs(null);
    setStatus('disconnected');
  }, [clearTimers, closeSocketOnly]);

  // Tapping [LIVE] disconnects; tapping [CONNECT] starts discovery race immediately
  const toggleConnection = useCallback(() => {
    if (status === 'connected') {
      disconnect();
    } else {
      connect();
    }
  }, [status, connect, disconnect]);

  // Trigger initial connect once when Phone Access turns ON (only reconnects on actual onclose)
  useEffect(() => {
    if (!isAccessEnabled) {
      return;
    }

    const activeSock = wsRef.current;
    if (
      (!activeSock || activeSock.readyState !== WebSocket.OPEN) &&
      statusRef.current === 'disconnected' &&
      !manualDisconnectRef.current &&
      !isScanningRef.current
    ) {
      shouldConnectRef.current = true;
      openConnectionRef.current && openConnectionRef.current();
    }
  }, [isAccessEnabled]);

  const sendRaw = useCallback((payload) => {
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
  }, []);

  const sendAction = useCallback(
    (payload, options = {}) => {
      if (!isAccessEnabledRef.current || !payload) {
        return false;
      }
      const stamped = { ...payload, ts: Date.now() };
      lastPayloadRef.current = stamped;

      // Never trigger React root state re-renders on 60fps CURSOR / SCROLL telemetry
      if (!HIGH_FREQ_ACTIONS.has(payload.action)) {
        const now = Date.now();
        if (now - lastPayloadUiAtRef.current >= 220) {
          lastPayloadUiAtRef.current = now;
          setLastPayload(stamped);
        }
      }

      if (sendRaw(payload)) {
        return true;
      }
      if (options.queueIfDisconnected) {
        pendingQueueRef.current = [...pendingQueueRef.current.slice(-6), payload];
      }
      return false;
    },
    [sendRaw]
  );

  // Send one explicit status alert whenever user toggles Master Privacy Switch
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
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && onConnectedRef.current) {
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

  // Strictly empty [] dependency array so React state updates never close wsRef
  useEffect(() => {
    return () => {
      shouldConnectRef.current = false;
      if (clearTimersRef.current) clearTimersRef.current();
      if (closeSocketOnlyRef.current) closeSocketOnlyRef.current();
    };
  }, []);

  return {
    address,
    setAddress: updateAddress,
    status,
    isConnected: status === 'connected',
    latencyMs,
    lastPayload,
    lastPayloadRef,
    connect,
    disconnect,
    toggleConnection,
    send: sendAction,
    sendAction,
    syncUserToPc,
  };
}
