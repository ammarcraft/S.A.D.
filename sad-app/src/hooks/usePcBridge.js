import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_BRIDGE_ADDRESS } from '../constants/theme';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';

const HIGH_FREQ_ACTIONS = new Set(['CURSOR', 'AIR_MOUSE_MOVE', 'SCROLL']);
const TAILSCALE_WS_URL_KEY = '@sad_tailscale_ws_url';
const LAST_WS_URL_KEY = '@sad_last_ws_url';
const NTFY_POLL_URL = 'https://ntfy.sh/sad_ammar_bridge_8765/json?poll=1';
const WS_HANDSHAKE_TIMEOUT_MS = 1800;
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

function isPrivateLanHost(host) {
  if (!host) return false;
  const cleanHost = String(host).split(':')[0].toLowerCase();
  if (cleanHost === '127.0.0.1' || cleanHost === 'localhost' || isTailscaleIp(cleanHost)) {
    return false;
  }
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(cleanHost);
}

/**
 * Normalizes any bare IP or pasted URL:
 * - "100.94.x.x" or "http://100.94.x.x:8765" -> "ws://100.94.x.x:8765"
 * - Strips all whitespace
 * - Tunnel domains -> "wss://<host>/ws"
 */
export function sanitizeWsUrl(raw) {
  let compact = String(raw || '').replace(/\s+/g, '');
  if (!compact) return '';

  compact = compact
    .replace(/^https:\/+/i, 'wss://')
    .replace(/^http:\/+/i, 'ws://')
    .replace(/^wss:\/+/i, 'wss://')
    .replace(/^ws:\/+/i, 'ws://')
    .replace(/\/+$/, '');

  if (!/^wss?:\/\//i.test(compact)) {
    const looksIpOrLocal =
      /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/.*)?$/i.test(compact) ||
      /^localhost(?::\d+)?(?:\/.*)?$/i.test(compact);
    compact = `${looksIpOrLocal ? 'ws' : 'wss'}://${compact}`;
  }

  // Append :8765 for bare IPv4/localhost ws:// URLs lacking an explicit port
  if (/^ws:\/\/(?:(?:\d{1,3}\.){3}\d{1,3}|localhost)$/i.test(compact)) {
    compact = `${compact}:8765`;
  }

  // Upgrade wss:// tunnels lacking an explicit /ws path to wss://<host>/ws
  if (/^wss:\/\/[a-zA-Z0-9._-]+(?::\d+)?$/i.test(compact)) {
    compact = `${compact}/ws`;
  }
  return compact;
}

export function isValidWsUrl(url) {
  return /^wss?:\/\/[a-zA-Z0-9._-]+(:\d{1,5})?(\/.*)?$/i.test(String(url || ''));
}

export function deriveHttpsBaseUrl(rawUrl) {
  const clean = String(rawUrl || '').replace(/\s+/g, '').replace(/\/+$/, '');
  if (!clean) return '';
  const noScheme = clean.replace(/^(?:wss?|https?):\/\//i, '');
  const hostPort = noScheme.split('/')[0];
  if (!hostPort) return '';
  const hostOnly = hostPort.split(':')[0];
  if (/^(?:127\.0\.0\.1|localhost|(?:\d{1,3}\.){3}\d{1,3})$/i.test(hostOnly)) {
    return `http://${hostOnly}:8080`;
  }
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
  const empty = { tailscaleIp: '', tailscaleUrl: '', lanIp: '', wsPort: 8765, httpPort: 8080, tunnelUrl: '', displayUrl: '' };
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
          const rawTs = String(info?.tailscale_ip || '').trim();
          const tailscaleIp = isTailscaleIp(rawTs) ? rawTs : '';
          const wsPort = Number(info?.ws_port) || 8765;
          const httpPort = Number(info?.http_port) || 8080;
          const tailscaleUrl = tailscaleIp ? `ws://${tailscaleIp}:${wsPort}` : '';
          const lanIp = String(info?.lan_ip || '').trim();
          const rawTunnel = String(info?.tunnel_url || '').trim();
          const cleanTunnel = rawTunnel ? sanitizeWsUrl(rawTunnel) : '';
          const tunnelUrl = cleanTunnel && isValidWsUrl(cleanTunnel) ? cleanTunnel : '';
          const displayUrl = tailscaleUrl || (lanIp ? `ws://${lanIp}:${wsPort}` : '') || tunnelUrl;
          if (tailscaleUrl || lanIp || tunnelUrl) {
            return { tailscaleIp, tailscaleUrl, lanIp, wsPort, httpPort, tunnelUrl, displayUrl };
          }
        } catch (_innerErr) {}
      }

      const urlMatch = msgRaw.match(/(?:wss?|https?):\/\/[^\s"'<>]+/i);
      if (urlMatch && urlMatch[0]) {
        const clean = sanitizeWsUrl(urlMatch[0]);
        if (isValidWsUrl(clean)) {
          const tsUrl = isTailscaleIp(clean) ? clean : '';
          return {
            tailscaleIp: tsUrl ? clean.replace(/^wss?:\/\//i, '').split(':')[0] : '',
            tailscaleUrl: tsUrl,
            lanIp: '',
            wsPort: 8765,
            httpPort: 8080,
            tunnelUrl: tsUrl ? '' : clean,
            displayUrl: clean,
          };
        }
      }
    } catch (_parseErr) {}
  }
  return empty;
}

async function fetchLatestNtfyDiscovery(timeoutMs = 2000) {
  try {
    const res = await fetchWithTimeout(
      NTFY_POLL_URL,
      { headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' } },
      timeoutMs
    );
    if (!res || !res.ok) {
      return { tailscaleIp: '', tailscaleUrl: '', lanIp: '', wsPort: 8765, httpPort: 8080, tunnelUrl: '', displayUrl: '' };
    }
    const text = await res.text();
    return parseNtfyDiscoveryText(text);
  } catch (_err) {
    return { tailscaleIp: '', tailscaleUrl: '', lanIp: '', wsPort: 8765, httpPort: 8080, tunnelUrl: '', displayUrl: '' };
  }
}

function buildPriorityWsUrls(currentCleanUrl, discovery = {}, savedTailscaleUrl = '') {
  const ordered = [];
  const seen = new Set();
  const pushUrl = (u) => {
    const clean = sanitizeWsUrl(u);
    if (!isValidWsUrl(clean) || seen.has(clean)) return;
    seen.add(clean);
    ordered.push(clean);
  };

  // Priority: 1. Tailscale P2P (100.*), 2. Entered URL, 3. Saved Tailscale, 4. USB 127.0.0.1, 5. LAN IP, 6. Tunnel
  if (discovery?.tailscaleUrl) pushUrl(discovery.tailscaleUrl);
  if (currentCleanUrl && isTailscaleIp(currentCleanUrl)) pushUrl(currentCleanUrl);
  if (savedTailscaleUrl && isTailscaleIp(savedTailscaleUrl)) pushUrl(savedTailscaleUrl);

  pushUrl('ws://127.0.0.1:8765');
  if (discovery?.lanIp) {
    pushUrl(`ws://${discovery.lanIp}:${discovery.wsPort || 8765}`);
  }
  if (currentCleanUrl && !isPrivateLanHost(currentCleanUrl.replace(/^wss?:\/\//i, '').split('/')[0])) {
    pushUrl(currentCleanUrl);
  }
  if (discovery?.tunnelUrl) {
    pushUrl(discovery.tunnelUrl);
  }

  return ordered;
}

function buildHttpsFallbackBases(discovery = {}, currentCleanUrl = '', savedTailscaleUrl = '') {
  const ordered = [];
  const seen = new Set();
  const pushBase = (u) => {
    const base = deriveHttpsBaseUrl(u);
    if (!base || seen.has(base)) return;
    seen.add(base);
    ordered.push(base);
  };

  if (discovery?.tailscaleUrl) pushBase(discovery.tailscaleUrl);
  if (currentCleanUrl && isTailscaleIp(currentCleanUrl)) pushBase(currentCleanUrl);
  if (savedTailscaleUrl && isTailscaleIp(savedTailscaleUrl)) pushBase(savedTailscaleUrl);

  pushBase('http://127.0.0.1:8080');
  if (discovery?.lanIp) {
    pushBase(`http://${discovery.lanIp}:${discovery.httpPort || 8080}`);
  }
  if (currentCleanUrl && !isPrivateLanHost(currentCleanUrl.replace(/^wss?:\/\//i, '').split('/')[0])) {
    pushBase(currentCleanUrl);
  }
  if (discovery?.tunnelUrl) {
    pushBase(discovery.tunnelUrl);
  }
  return ordered;
}

/**
 * Dual-Transport WebSocket + Automatic HTTPS Relay PC Bridge Client:
 * - Polls https://ntfy.sh/sad_ammar_bridge_8765/json?poll=1 for rotating localhost.run URLs
 * - Tries wss://<host>/ws (and ws://127.0.0.1:8765 for USB/local) first with 2500ms handshake timeout
 * - Automatically engages HTTPS_BRIDGE (POST /api/cmd + 1200ms GET /api/state poll) if WS upgrades throttle
 * - Strictly empty [] unmount lifecycle so UI updates never tear down an active bridge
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
  const [address, setAddress] = useState(() => sanitizeWsUrl(DEFAULT_BRIDGE_ADDRESS));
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

  const shouldConnectRef = useRef(false);
  const isScanningRef = useRef(false);
  const scanTokenRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const heartbeatTimerRef = useRef(null);
  const httpsPollTimerRef = useRef(null);
  const connectTimeoutRef = useRef(null);
  const addressRef = useRef(sanitizeWsUrl(DEFAULT_BRIDGE_ADDRESS));
  const savedTailscaleWsRef = useRef('');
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

  const handleServerEvent = useCallback((msg) => {
    if (!msg || typeof msg !== 'object') return;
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
  }, []);

  const persistTailscaleIfMatch = useCallback((candidateUrl) => {
    const clean = sanitizeWsUrl(candidateUrl);
    if (isValidWsUrl(clean) && isTailscaleIp(clean)) {
      savedTailscaleWsRef.current = clean;
      AsyncStorage.setItem(TAILSCALE_WS_URL_KEY, clean).catch(() => {});
      AsyncStorage.setItem(LAST_WS_URL_KEY, clean).catch(() => {});
      return clean;
    }
    return '';
  }, []);

  // Restore Tailscale 100.* URL permanently; only allow ntfy.sh to replace it with a newer Tailscale IP
  useEffect(() => {
    let mounted = true;
    (async () => {
      let hasSavedTailscale = false;
      try {
        const [savedTs, savedLast] = await Promise.all([
          AsyncStorage.getItem(TAILSCALE_WS_URL_KEY),
          AsyncStorage.getItem(LAST_WS_URL_KEY),
        ]);
        const tsCandidate = sanitizeWsUrl(savedTs || (isTailscaleIp(savedLast) ? savedLast : ''));
        if (mounted && isValidWsUrl(tsCandidate) && isTailscaleIp(tsCandidate)) {
          hasSavedTailscale = true;
          savedTailscaleWsRef.current = tsCandidate;
          if (!userEditedAddressRef.current) {
            addressRef.current = tsCandidate;
            setAddress(tsCandidate);
          }
        } else if (mounted && savedLast && !userEditedAddressRef.current) {
          const cleanLast = sanitizeWsUrl(savedLast);
          const host = cleanLast.replace(/^wss?:\/\//i, '').split('/')[0];
          if (isValidWsUrl(cleanLast) && !isPrivateLanHost(host)) {
            addressRef.current = cleanLast;
            setAddress(cleanLast);
          }
        }
      } catch (_e) {}

      try {
        const discovery = await fetchLatestNtfyDiscovery();
        if (!mounted) return;
        if (discovery?.tailscaleUrl && isTailscaleIp(discovery.tailscaleUrl)) {
          const tsUrl = persistTailscaleIfMatch(discovery.tailscaleUrl);
          if (tsUrl && !userEditedAddressRef.current) {
            addressRef.current = tsUrl;
            setAddress(tsUrl);
          }
          return;
        }
        // Never overwrite saved or active Tailscale 100.* URL with LAN 192.168.* or old tunnel URLs
        const activeIsTailscale = hasSavedTailscale || isTailscaleIp(addressRef.current) || isTailscaleIp(savedTailscaleWsRef.current);
        const fallbackUrl = discovery?.displayUrl || discovery?.tunnelUrl;
        if (!activeIsTailscale && fallbackUrl && !userEditedAddressRef.current) {
          addressRef.current = fallbackUrl;
          setAddress(fallbackUrl);
        }
      } catch (_e) {}
    })();

    return () => {
      mounted = false;
    };
  }, [persistTailscaleIfMatch]);

  const updateAddress = useCallback(
    (nextVal) => {
      userEditedAddressRef.current = true;
      const raw = String(nextVal || '').replace(/\s+/g, '');
      const normalized = raw
        .replace(/^https:\/+/i, 'wss://')
        .replace(/^http:\/+/i, 'ws://');
      addressRef.current = normalized;
      setAddress(normalized);
      persistTailscaleIfMatch(normalized);
    },
    [persistTailscaleIfMatch]
  );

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
      try {
        const res = await fetchWithTimeout(
          `${base}/api/cmd`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          3000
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

      if (winningUrl) {
        const cleanWinner = sanitizeWsUrl(winningUrl);
        const persistedTs = persistTailscaleIfMatch(cleanWinner);
        if (persistedTs || !isTailscaleIp(savedTailscaleWsRef.current)) {
          addressRef.current = cleanWinner;
          userEditedAddressRef.current = false;
          setAddress(cleanWinner);
          AsyncStorage.setItem(LAST_WS_URL_KEY, cleanWinner).catch(() => {});
        }
      }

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
      httpsBaseUrlRef.current = baseUrl;
      httpsSeqRef.current = initialSeq;
      httpsFailCountRef.current = 0;
      attemptRef.current = 0;

      const rawDisplay = sanitizeWsUrl(baseUrl).replace(/^(ws:\/\/(?:\d{1,3}\.){3}\d{1,3}|ws:\/\/localhost):8080$/i, '$1:8765');
      if (rawDisplay) {
        const persistedTs = persistTailscaleIfMatch(rawDisplay);
        if (persistedTs || !isTailscaleIp(savedTailscaleWsRef.current)) {
          addressRef.current = rawDisplay;
          userEditedAddressRef.current = false;
          setAddress(rawDisplay);
          AsyncStorage.setItem(LAST_WS_URL_KEY, rawDisplay).catch(() => {});
        }
      }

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

    // Poll ntfy.sh for tailscale_ip + lan_ip, preserving any saved/active 100.* Tailscale URL
    const discovery = await fetchLatestNtfyDiscovery();
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (discovery?.tailscaleUrl && isTailscaleIp(discovery.tailscaleUrl)) {
      const tsUrl = persistTailscaleIfMatch(discovery.tailscaleUrl);
      if (tsUrl && (!userEditedAddressRef.current || !isTailscaleIp(addressRef.current))) {
        addressRef.current = tsUrl;
        setAddress(tsUrl);
      }
    } else {
      const hasActiveTs = isTailscaleIp(addressRef.current) || isTailscaleIp(savedTailscaleWsRef.current);
      const preferredDisplay = discovery?.displayUrl || discovery?.tunnelUrl;
      if (!hasActiveTs && preferredDisplay && preferredDisplay !== addressRef.current && !userEditedAddressRef.current) {
        addressRef.current = preferredDisplay;
        setAddress(preferredDisplay);
      }
    }

    const cleanUrl = sanitizeWsUrl(addressRef.current);
    persistTailscaleIfMatch(cleanUrl);
    if (cleanUrl && cleanUrl !== addressRef.current) {
      addressRef.current = cleanUrl;
      setAddress(cleanUrl);
    }

    const wsCandidates = buildPriorityWsUrls(cleanUrl, discovery, savedTailscaleWsRef.current);

    // 1. Probe Tailscale ws://100.*:8765 first alongside USB 127.0.0.1 and LAN up to 1800ms
    const wsWinner = await probeBatchAsync(wsCandidates, WS_HANDSHAKE_TIMEOUT_MS, myToken);
    if (scanTokenRef.current !== myToken || !shouldConnectRef.current) return;

    if (wsWinner) {
      activateWinnerSocket(wsWinner.sock, wsWinner.url);
      return;
    }

    // 2. Automatic HTTP/HTTPS Relay Fallback (http://<tailscale_ip>:8080, http://127.0.0.1:8080, http://<lan_ip>:8080)
    const httpsBases = buildHttpsFallbackBases(discovery, cleanUrl, savedTailscaleWsRef.current);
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
    persistTailscaleIfMatch,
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

  // Initial connect when Phone Access turns ON (only reconnects on true drop)
  useEffect(() => {
    if (!isAccessEnabled) {
      return;
    }
    const alreadyOpen =
      (transportModeRef.current === 'WS' && wsRef.current?.readyState === WebSocket.OPEN) ||
      (transportModeRef.current === 'HTTPS' && Boolean(httpsBaseUrlRef.current));

    if (!alreadyOpen && statusRef.current === 'disconnected' && !manualDisconnectRef.current && !isScanningRef.current) {
      shouldConnectRef.current = true;
      openConnectionRef.current && openConnectionRef.current();
    }
  }, [isAccessEnabled]);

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
          if (httpsCursorInFlightRef.current || now - lastHttpsCursorAtRef.current < 65) {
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
      const stamped = { ...payload, ts: Date.now() };
      lastPayloadRef.current = stamped;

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

  // Strictly empty [] dependency array so UI re-renders never tear down active bridge
  useEffect(() => {
    return () => {
      shouldConnectRef.current = false;
      if (clearTimersRef.current) clearTimersRef.current();
      if (closeTransportOnlyRef.current) closeTransportOnlyRef.current();
    };
  }, []);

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
    syncUserToPc,
  };
}
