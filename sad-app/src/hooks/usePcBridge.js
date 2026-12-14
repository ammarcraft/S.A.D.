import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_BRIDGE_ADDRESS } from '../constants/theme';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';

const HIGH_FREQ_ACTIONS = new Set(['CURSOR', 'SCROLL']);
const LAST_WS_URL_KEY = '@sad_last_ws_url';
const PRIORITY_ANCHORS = [
  'ws://10.245.166.220:8765',
  'ws://127.0.0.1:8765',
  'ws://192.168.1.248:8765',
];
const SUBNET_BATCH_SIZE = 30;
const PRIMARY_RACE_TIMEOUT_MS = 1200;
const BATCH_PROBE_TIMEOUT_MS = 450;

function sanitizeWsUrl(raw) {
  const compact = String(raw || '').replace(/\s+/g, '');
  if (!compact) return '';
  const withScheme = /^ws:\/\//i.test(compact)
    ? compact
    : compact.replace(/^ws:\/*/i, 'ws://');
  const finalUrl = /^ws:\/\//i.test(withScheme) ? withScheme : `ws://${withScheme}`;
  return finalUrl.replace(/^ws:\/+/i, 'ws://');
}

function isValidWsUrl(url) {
  return /^ws:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?(\/.*)?$/.test(url);
}

function buildDiscoveryQueue(currentCleanUrl) {
  const prioritySet = [];
  const addPriority = (u) => {
    const clean = sanitizeWsUrl(u);
    if (isValidWsUrl(clean) && !prioritySet.includes(clean)) {
      prioritySet.push(clean);
    }
  };

  addPriority(currentCleanUrl);
  for (const anchor of PRIORITY_ANCHORS) addPriority(anchor);

  const subnetCandidates = [];
  const seen = new Set(prioritySet);
  const pushSubnetRange = (prefix, maxHost = 254) => {
    for (let host = 1; host <= maxHost; host++) {
      const url = `ws://${prefix}.${host}:8765`;
      if (!seen.has(url)) {
        seen.add(url);
        subnetCandidates.push(url);
      }
    }
  };

  // Prioritize custom current subnet if user entered another local IP
  const ipMatch = String(currentCleanUrl || '').match(/^ws:\/\/(\d+\.\d+\.\d+)\.\d+(?::\d+)?/i);
  if (ipMatch && ipMatch[1]) {
    pushSubnetRange(ipMatch[1], 254);
  }

  pushSubnetRange('10.245.166', 254);
  pushSubnetRange('192.168.43', 254);
  pushSubnetRange('192.168.137', 254);
  pushSubnetRange('172.20.10', 15);

  return { priorityUrls: prioritySet, subnetUrls: subnetCandidates };
}

/**
 * Zero-Config WebSocket PC Bridge client (defaults to ws://10.245.166.220:8765).
 * Persists last working URL in @sad_last_ws_url and auto-discovers changing hotspot/Wi-Fi IPs.
 */
export function usePcBridge({
  isAccessEnabled = false,
  accessChangeSeq = 0,
  onConnected,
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
  const onUsersListRef = useRef(onUsersList);
  onUsersListRef.current = onUsersList;
  const onSensitivityRef = useRef(onSensitivityUpdate);
  onSensitivityRef.current = onSensitivityUpdate;
  const onVoiceResultRef = useRef(onVoiceResult);
  onVoiceResultRef.current = onVoiceResult;

  // Restore last working WebSocket URL from AsyncStorage on mount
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
    return () => {
      mounted = false;
    };
  }, []);

  const updateAddress = useCallback((nextVal) => {
    const clean = String(nextVal || '').replace(/\s+/g, '');
    addressRef.current = clean;
    setAddress(clean);
  }, []);

  useEffect(() => {
    addressRef.current = String(address || '').replace(/\s+/g, '');
  }, [address]);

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
      if (connectTimeoutRef.current) {
        clearTimeout(connectTimeoutRef.current);
        connectTimeoutRef.current = null;
      }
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
          if (msg.type === 'PONG' && typeof msg.t === 'number') {
            setLatencyMs(Math.max(1, Date.now() - msg.t));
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
            wsRef.current.send(JSON.stringify({ action: 'PING', t: Date.now() }));
          } catch (_e) {}
        }
      };
      sendPing();
      heartbeatTimerRef.current = setInterval(sendPing, 2500);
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
    clearTimers();
    closeSocketOnly();
    lastAttemptAtRef.current = Date.now();

    const myToken = scanTokenRef.current;
    isScanningRef.current = true;
    const cleanUrl = sanitizeWsUrl(addressRef.current);
    const { priorityUrls, subnetUrls } = buildDiscoveryQueue(cleanUrl);

    setStatus(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    // Phase 1 (0-1200ms): Race current URL, 10.245.166.220, 127.0.0.1, and 192.168.1.248
    const primaryWinner = await probeBatchAsync(priorityUrls, PRIMARY_RACE_TIMEOUT_MS, myToken);
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (primaryWinner) {
      activateWinnerSocket(primaryWinner.sock, primaryWinner.url);
      return;
    }

    // Phase 2: Auto-discover across active hotspot/Wi-Fi subnets in parallel batches of 30
    for (let i = 0; i < subnetUrls.length; i += SUBNET_BATCH_SIZE) {
      if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;
      const chunk = subnetUrls.slice(i, i + SUBNET_BATCH_SIZE);
      const found = await probeBatchAsync(chunk, BATCH_PROBE_TIMEOUT_MS, myToken);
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

  useEffect(() => {
    openConnectionRef.current = openConnection;
  }, [openConnection]);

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

  // Tapping [LIVE] disconnects; tapping [CONNECT] immediately starts race + subnet discovery
  const toggleConnection = useCallback(() => {
    if (status === 'connected') {
      disconnect();
    } else {
      connect();
    }
  }, [status, connect, disconnect]);

  // Auto-retry every 2200ms while disconnected whenever isAccessEnabled is true (without interrupting active scan)
  useEffect(() => {
    if (!isAccessEnabled) {
      return;
    }

    if (statusRef.current === 'disconnected' && !manualDisconnectRef.current && !isScanningRef.current) {
      shouldConnectRef.current = true;
      openConnectionRef.current && openConnectionRef.current();
    }

    const retryInterval = setInterval(() => {
      if (!isAccessEnabledRef.current || manualDisconnectRef.current || isScanningRef.current) {
        return;
      }
      const sock = wsRef.current;
      const isOpen = sock && sock.readyState === WebSocket.OPEN;
      if (isOpen || statusRef.current === 'connected') return;

      if (Date.now() - lastAttemptAtRef.current >= 2150) {
        shouldConnectRef.current = true;
        if (openConnectionRef.current) {
          openConnectionRef.current();
        }
      }
    }, 2200);

    return () => clearInterval(retryInterval);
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

  useEffect(() => {
    return () => {
      shouldConnectRef.current = false;
      clearTimers();
      closeSocketOnly();
    };
  }, [clearTimers, closeSocketOnly]);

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
