import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_BRIDGE_ADDRESS } from '../constants/theme';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';

const HIGH_FREQ_ACTIONS = new Set(['CURSOR', 'SCROLL']);

/**
 * WebSocket PC Bridge client synced with pc_agent.py (ws://192.168.1.248:8765).
 * Enforces Master Privacy Kill-Switch (isAccessEnabled) at the outbound send() gate.
 */
export function usePcBridge({
  isAccessEnabled = false,
  accessChangeSeq = 0,
  onConnected,
  onUsersList,
  onSensitivityUpdate,
} = {}) {
  const [address, setAddress] = useState(DEFAULT_BRIDGE_ADDRESS);
  const [status, setStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
  const [latencyMs, setLatencyMs] = useState(null);
  const [lastPayload, setLastPayload] = useState(null);

  const wsRef = useRef(null);
  const shouldConnectRef = useRef(false);
  const reconnectTimerRef = useRef(null);
  const heartbeatTimerRef = useRef(null);
  const addressRef = useRef(address);
  const attemptRef = useRef(0);
  const openConnectionRef = useRef(null);
  const pendingQueueRef = useRef([]);
  const isAccessEnabledRef = useRef(Boolean(isAccessEnabled));
  isAccessEnabledRef.current = Boolean(isAccessEnabled);
  const lastHandledSeqRef = useRef(0);
  const lastPayloadRef = useRef(null);
  const lastPayloadUiAtRef = useRef(0);

  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const onUsersListRef = useRef(onUsersList);
  onUsersListRef.current = onUsersList;
  const onSensitivityRef = useRef(onSensitivityUpdate);
  onSensitivityRef.current = onSensitivityUpdate;

  useEffect(() => {
    addressRef.current = address;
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
  }, []);

  const closeSocketOnly = useCallback(() => {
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
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (!shouldConnectRef.current) return;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    const delay = Math.min(4000, 1000 + attemptRef.current * 750);
    attemptRef.current += 1;
    reconnectTimerRef.current = setTimeout(() => {
      if (shouldConnectRef.current && openConnectionRef.current) {
        openConnectionRef.current();
      }
    }, delay);
  }, []);

  const openConnection = useCallback(() => {
    clearTimers();
    closeSocketOnly();

    const cleanHost = addressRef.current.trim().replace(/^ws:\/\//i, '');
    if (!cleanHost) {
      setStatus('disconnected');
      return;
    }

    const url = `ws://${cleanHost}`;
    setStatus(attemptRef.current > 0 ? 'reconnecting' : 'connecting');

    let socket;
    try {
      socket = new WebSocket(url);
    } catch (_err) {
      setStatus('reconnecting');
      scheduleReconnect();
      return;
    }

    wsRef.current = socket;

    socket.onopen = () => {
      if (wsRef.current !== socket) return;
      attemptRef.current = 0;
      setStatus('connected');

      if (pendingQueueRef.current.length > 0) {
        const queued = [...pendingQueueRef.current];
        pendingQueueRef.current = [];
        if (isAccessEnabledRef.current) {
          for (const item of queued) {
            try {
              socket.send(JSON.stringify(item));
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
    };

    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (!msg) return;
        if (msg.type === 'PONG' && typeof msg.t === 'number') {
          setLatencyMs(Math.max(1, Date.now() - msg.t));
        } else if (msg.type === 'USERS_LIST' && Array.isArray(msg.users)) {
          if (onUsersListRef.current) onUsersListRef.current(msg.users);
        } else if (msg.type === 'SENSITIVITY_UPDATE' && typeof msg.value === 'number') {
          if (onSensitivityRef.current) onSensitivityRef.current(msg.value);
        }
      } catch (_err) {}
    };

    socket.onerror = () => {};

    socket.onclose = () => {
      if (wsRef.current !== socket) return;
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
  }, [clearTimers, closeSocketOnly, scheduleReconnect]);

  useEffect(() => {
    openConnectionRef.current = openConnection;
  }, [openConnection]);

  const connect = useCallback(() => {
    shouldConnectRef.current = true;
    attemptRef.current = 0;
    openConnection();
  }, [openConnection]);

  const disconnect = useCallback(() => {
    shouldConnectRef.current = false;
    attemptRef.current = 0;
    clearTimers();
    closeSocketOnly();
    setLatencyMs(null);
    setStatus('disconnected');
  }, [clearTimers, closeSocketOnly]);

  const toggleConnection = useCallback(() => {
    if (status === 'connected' || status === 'connecting' || status === 'reconnecting') {
      disconnect();
    } else {
      connect();
    }
  }, [status, connect, disconnect]);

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
    setAddress,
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
