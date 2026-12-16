import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Dimensions,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import * as Clipboard from 'expo-clipboard';
import { BlurTargetView } from 'expo-blur';
import * as Haptics from 'expo-haptics';

import { COLORS, MODES } from './src/constants/theme';
import {
  INDEX_TIP_EMA_ALPHA,
  PALM_EMA_ALPHA,
  isInsideUpperFaceZone,
} from './src/utils/handSkeletonKinematics';
import { PrivacyProvider, usePrivacy } from './src/context/PrivacyContext';
import { useReliableCameraPermission } from './src/hooks/useReliableCameraPermission';
import {
  appendSecurityLog,
  clearSecurityLogs,
  deleteEnrolledUser,
  loadEnrolledUsers,
  loadSecurityLogs,
  saveEnrolledUsers,
  upsertEnrolledUser,
} from './src/utils/biometricStorage';

import { usePcBridge } from './src/hooks/usePcBridge';
import { useSoundRadar } from './src/hooks/useSoundRadar';
import { useDeskDoubleTap } from './src/hooks/useDeskDoubleTap';
import { usePrivacyPresence } from './src/hooks/usePrivacyPresence';
import { useRealCommsBridge } from './src/hooks/useRealCommsBridge';

import BiometricGateway from './src/components/BiometricGateway';
import AdminDashboardModal from './src/components/AdminDashboardModal';
import TopBridgeBar from './src/components/TopBridgeBar';
import SpatialVisor from './src/components/SpatialVisor';
import ModeSegmentBar from './src/components/ModeSegmentBar';
import ModeActionDeck from './src/components/ModeActionDeck';
import SoundRadarBanner from './src/components/SoundRadarBanner';
import DeskDoubleTapWave from './src/components/DeskDoubleTapWave';
import PrivacyShutterOverlay from './src/components/PrivacyShutterOverlay';
import EclipseFloatingOrb from './src/components/EclipseFloatingOrb';
import PrivacyControlCard from './src/components/PrivacyControlCard';
import PrivacySettingsModal from './src/components/PrivacySettingsModal';
import CallTranscriptCard from './src/components/CallTranscriptCard';
import NotificationHubCard from './src/components/NotificationHubCard';

function SadAppShell() {
  const { isAccessEnabled, accessChangeSeq } = usePrivacy();
  const { height: winHeight } = useWindowDimensions();
  const [users, setUsers] = useState([]);
  const [securityLogs, setSecurityLogs] = useState([]);
  const [activeUser, setActiveUser] = useState(null);
  const [eyewearTag, setEyewearTag] = useState('BARE FACE');
  const [gatewayTab, setGatewayTab] = useState('CREATE');
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [activeMode, setActiveMode] = useState(MODES[0]); // 01 GUARD default
  const [sensitivity, setSensitivity] = useState(0.65);
  const [airCursor, setAirCursor] = useState(null);
  const [handDetected, setHandDetected] = useState(false);
  const airCursorRef = useRef(null);
  const lastCursorUiAtRef = useRef(0);
  const lastCursorEmitAtRef = useRef(0);
  const lastEmittedCursorRef = useRef(null);
  const [lastGestureLabel, setLastGestureLabel] = useState(null);
  const handStreakRef = useRef(0);
  const handLostTimerRef = useRef(null);

  // Always-on Hands-Free Voice state
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [voiceAvailable, setVoiceAvailable] = useState(true);
  const [voiceActive, setVoiceActive] = useState(false);
  const [lastHeardPhrase, setLastHeardPhrase] = useState('');
  const [lastTriggeredCmd, setLastTriggeredCmd] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const update = await Updates.checkForUpdateAsync();
        if (update?.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
        }
      } catch (_otaErr) {}
    })();
  }, []);

  useEffect(() => {
    if (activeMode.id !== 'PC_MOUSE') {
      handStreakRef.current = 0;
      if (handLostTimerRef.current) {
        clearTimeout(handLostTimerRef.current);
        handLostTimerRef.current = null;
      }
      setHandDetected(false);
    }
  }, [activeMode.id]);

  // Eclipse Floating Orb Alert state (Calls, Notifications, Knock! Knock!)
  const [eclipseAlert, setEclipseAlert] = useState(null);
  const [ackAlertCard, setAckAlertCard] = useState(null);
  const ackTimerRef = useRef(null);

  const usersRef = useRef(users);
  usersRef.current = users;
  const activeUserRef = useRef(activeUser);
  activeUserRef.current = activeUser;

  const blurTargetRef = useRef(null);
  const gestureClearTimerRef = useRef(null);
  const bridgeRef = useRef(null);

  const {
    hasCameraPermission,
    requestPermission: requestCameraPermission,
    syncCameraPermission,
  } = useReliableCameraPermission({ autoRequestWhen: isAccessEnabled });

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [loadedUsers, loadedLogs] = await Promise.all([
        loadEnrolledUsers(),
        loadSecurityLogs(),
      ]);
      if (!mounted) return;
      setUsers(loadedUsers);
      setSecurityLogs(loadedLogs);
      setGatewayTab(loadedUsers.length === 0 ? 'CREATE' : 'LOGIN');
    })();
    return () => {
      mounted = false;
      if (gestureClearTimerRef.current) clearTimeout(gestureClearTimerRef.current);
      if (ackTimerRef.current) clearTimeout(ackTimerRef.current);
      if (handLostTimerRef.current) clearTimeout(handLostTimerRef.current);
    };
  }, []);

  // Request camera & microphone permissions ONLY when Master Privacy Switch is toggled ON
  useEffect(() => {
    if (!isAccessEnabled) {
      setEclipseAlert(null);
      return;
    }
    syncCameraPermission();
    if (accessChangeSeq > 0) {
      (async () => {
        try {
          const granted = await syncCameraPermission();
          if (!granted && !hasCameraPermission) {
            await requestCameraPermission();
          }
        } catch (_e) {}
        try {
          await requestRecordingPermissionsAsync();
        } catch (_e) {}
      })();
    }
  }, [
    isAccessEnabled,
    accessChangeSeq,
    hasCameraPermission,
    syncCameraPermission,
    requestCameraPermission,
  ]);

  const requestBothPermissions = useCallback(async () => {
    try {
      await requestCameraPermission();
    } catch (_e) {}
    try {
      await requestRecordingPermissionsAsync();
    } catch (_e) {}
  }, [requestCameraPermission]);

  const logSecurityEvent = useCallback(async (entry) => {
    const next = await appendSecurityLog(entry);
    setSecurityLogs(next);
  }, []);

  // Merge live authority updates broadcast from PC Command Center
  const handleUsersListFromPc = useCallback(async (pcUsers) => {
    if (!Array.isArray(pcUsers) || pcUsers.length === 0) return;
    const pcMap = new Map(pcUsers.map((u) => [u.id, u]));
    const updated = usersRef.current.map((localUser) => {
      const remote = pcMap.get(localUser.id);
      if (!remote) return localUser;
      return {
        ...localUser,
        role: remote.role || localUser.role,
        permissions: remote.permissions || localUser.permissions,
      };
    });
    setUsers(updated);
    await saveEnrolledUsers(updated);

    if (activeUserRef.current) {
      const remoteActive = pcMap.get(activeUserRef.current.id);
      if (remoteActive) {
        setActiveUser((prev) =>
          prev
            ? {
                ...prev,
                role: remoteActive.role || prev.role,
                permissions: remoteActive.permissions || prev.permissions,
              }
            : prev
        );
      }
    }
  }, []);

  const handleBridgeConnected = useCallback(() => {
    if (!bridgeRef.current) return;
    for (const u of usersRef.current) {
      bridgeRef.current.syncUserToPc(u, { queueIfDisconnected: false });
    }
    if (commsBridgeRef.current?.flushOfflineQueue) {
      commsBridgeRef.current.flushOfflineQueue();
    }
  }, []);

  const executeVoiceCommandRef = useRef(null);
  const commsBridgeRef = useRef(null);
  const [recapListening, setRecapListening] = useState(false);
  const recapListeningRef = useRef(false);
  recapListeningRef.current = recapListening;

  const handleVoiceResult = useCallback((msg) => {
    if (!msg) return;
    const cleanTranscript = String(msg.transcript || '').trim();
    if (cleanTranscript && recapListeningRef.current) {
      commsBridgeRef.current?.appendPostCallSummaryTurn(cleanTranscript, 'RECAP');
      setRecapListening(false);
      return;
    }
    const callRunning = Boolean(
      commsBridgeRef.current?.isCallActiveSync?.() || commsBridgeRef.current?.callSession?.active
    );
    if (cleanTranscript && callRunning) {
      commsBridgeRef.current.recordCallSpeechTurn(null, cleanTranscript, 'VOICE');
    }
    // Accept mode switches ONLY from high-confidence PC-transcribed commands while PC bridge is LIVE
    if (msg.matched && msg.command && bridgeRef.current?.isConnected) {
      if (cleanTranscript && executeVoiceCommandRef.current) {
        executeVoiceCommandRef.current(msg.command, cleanTranscript, {
          fromTranscribedBridge: true,
        });
      }
    } else if (cleanTranscript) {
      setLastHeardPhrase(cleanTranscript);
    }
  }, []);

  const handleSyncAck = useCallback((msg) => {
    if (commsBridgeRef.current?.handleSyncAck) {
      commsBridgeRef.current.handleSyncAck(msg);
    }
  }, []);

  const handleRemoteStateCleared = useCallback(() => {
    if (commsBridgeRef.current?.clearLocalCommsState) {
      commsBridgeRef.current.clearLocalCommsState();
    }
  }, []);

  const handlePcBridgeMessage = useCallback((msg) => {
    if (commsBridgeRef.current?.handlePcServerMessage) {
      commsBridgeRef.current.handlePcServerMessage(msg);
    }
  }, []);

  const bridge = usePcBridge({
    isAccessEnabled,
    accessChangeSeq,
    onConnected: handleBridgeConnected,
    onMessage: handlePcBridgeMessage,
    onUsersList: handleUsersListFromPc,
    onSensitivityUpdate: (val) => setSensitivity(val),
    onVoiceResult: handleVoiceResult,
    onSyncAck: handleSyncAck,
    onStateCleared: handleRemoteStateCleared,
  });
  bridgeRef.current = bridge;

  // Real Android Call & Notification Bridge -> PC Command Center
  const commsBridge = useRealCommsBridge({
    isConnected: bridge.isConnected,
    sendAction: bridge.sendAction,
    isAccessEnabled,
    accessChangeSeq,
  });
  commsBridgeRef.current = commsBridge;

  const handleClearAllComms = useCallback(() => {
    Alert.alert(
      'Clear All Logs?',
      'Are you sure you want to clear all calls and notifications?',
      [
        { text: 'No', style: 'cancel' },
        {
          text: 'Yes',
          style: 'destructive',
          onPress: async () => {
            if (commsBridgeRef.current?.clearLocalCommsState) {
              await commsBridgeRef.current.clearLocalCommsState();
            }
            if (bridgeRef.current?.clearAllOnPc) {
              await bridgeRef.current.clearAllOnPc();
            }
          },
        },
      ]
    );
  }, []);

  const handleLogBreach = useCallback(
    (reason) => {
      logSecurityEvent({
        type: reason === 'PEEK' ? 'PRIVACY_BREACH_PEEK' : 'PRIVACY_BREACH_AWAY',
        userName: activeUser?.name || 'OPERATOR',
        detail:
          reason === 'PEEK'
            ? 'Multiple faces detected (>=2) — display frozen'
            : 'No operator face for 3s — display frozen',
      });
    },
    [activeUser, logSecurityEvent]
  );

  const privacy = usePrivacyPresence({
    activeMode,
    isAuthenticated: Boolean(activeUser) && isAccessEnabled,
    onLogBreach: handleLogBreach,
  });

  const handleKnockDetected = useCallback(
    (source) => {
      if (!isAccessEnabled) return;
      setEclipseAlert({
        id: `knock_${Date.now()}`,
        kind: 'KNOCK',
        title: 'Knock! Knock!',
        body: 'Someone knocked or called out near your desk',
      });
      bridge.sendAction({
        action: 'GAZE_ALERT',
        title: 'Knock! Knock!',
        body: 'Someone knocked or called out near your desk',
      });
      logSecurityEvent({
        type: 'KNOCK_DETECTED',
        userName: activeUser?.name || 'SYSTEM',
        detail: `Knock! Knock! (${source})`,
      });
    },
    [isAccessEnabled, bridge.sendAction, activeUser, logSecurityEvent]
  );

  const handleVoiceClipReady = useCallback(() => {
    // Zero-recording policy: do not record, store, or transmit voice audio clips
  }, []);

  const soundRadar = useSoundRadar({
    onKnockDetected: handleKnockDetected,
    onVoiceClipReady: handleVoiceClipReady,
    isAccessEnabled,
    paused: !activeUser,
    voiceEnabled: false,
    voiceBridgeLive: false,
  });

  // Sync real incoming Calls & Notifications from useRealCommsBridge -> Eclipse Orb flare
  useEffect(() => {
    if (commsBridge.latestCommsAlert) {
      setEclipseAlert(commsBridge.latestCommsAlert);
    }
  }, [commsBridge.latestCommsAlert]);

  const handleOrbSelectMouse = useCallback(() => {
    if (activeUserRef.current) {
      setAdminOpen(false);
      setActiveMode(MODES[1]); // 02 AIR MOUSE
    }
  }, []);

  const handleOrbSelectProfile = useCallback(() => {
    if (activeUserRef.current) {
      setAdminOpen(true);
    } else {
      setGatewayTab('LOGIN');
    }
  }, []);

  const handleOrbSelectAlert = useCallback(() => {
    const current = eclipseAlert;
    setAckAlertCard(
      current || {
        id: `clear_${Date.now()}`,
        kind: 'CLEAR',
        title: 'ECLIPSE RADAR // ALL CLEAR',
        body: 'No pending incoming calls, messages, or knocks.',
      }
    );
    setEclipseAlert(null);
    commsBridge.clearCommsAlert();
    if (ackTimerRef.current) clearTimeout(ackTimerRef.current);
    ackTimerRef.current = setTimeout(() => {
      setAckAlertCard(null);
    }, 6500);
  }, [eclipseAlert, commsBridge]);

  const handleDeskDoubleTap = useCallback(() => {
    if (!isAccessEnabled) return;
    if (activeUserRef.current?.permissions?.deskMute === false) return;
    bridge.sendAction({ action: 'TABLE_DOUBLE_TAP' });
    logSecurityEvent({
      type: 'DESK_TAP_MUTE',
      userName: activeUser?.name || 'OPERATOR',
      detail: 'Stealth desk double-tap -> PC mute toggled',
    });
  }, [isAccessEnabled, bridge.sendAction, activeUser, logSecurityEvent]);

  const deskTap = useDeskDoubleTap({
    enabled: Boolean(activeUser) && isAccessEnabled,
    onDoubleTap: handleDeskDoubleTap,
  });

  const showGestureLabel = useCallback((label) => {
    setLastGestureLabel(label);
    if (gestureClearTimerRef.current) clearTimeout(gestureClearTimerRef.current);
    gestureClearTimerRef.current = setTimeout(() => {
      setLastGestureLabel(null);
    }, 1200);
  }, []);

  const handleSelectSensitivity = useCallback(
    (val) => {
      setSensitivity(val);
      bridge.sendAction({ action: 'SET_SENSITIVITY', value: val });
    },
    [bridge.sendAction]
  );

  const executeVoiceCommand = useCallback(
    (cmd, phrase, opts = {}) => {
      const canSwitchMode =
        Boolean(opts.isManualTap) ||
        (Boolean(bridgeRef.current?.isConnected) && Boolean(opts.fromTranscribedBridge));
      const perms = activeUserRef.current?.permissions || { airMouse: true };

      if (cmd === 'SWITCH_PC' || cmd === 'GUARD_MODE' || cmd === 'TELEPORT' || cmd === 'LOCK') {
        if (!canSwitchMode) {
          return;
        }
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setLastTriggeredCmd(cmd);
      if (phrase) setLastHeardPhrase(phrase);
      setTimeout(() => setLastTriggeredCmd(null), 1600);

      if (cmd === 'SWITCH_PC') {
        setActiveMode(MODES[1]);
      } else if (cmd === 'GUARD_MODE') {
        setActiveMode(MODES[0]);
      } else if (cmd === 'TELEPORT') {
        setActiveMode(MODES[2]);
      } else if (cmd === 'LOCK') {
        setActiveMode(MODES[0]);
        privacy.cyclePeekAwaySimulation();
      } else if (cmd === 'CLICK' && perms.airMouse !== false) {
        bridge.sendAction({ action: 'CLICK' });
      } else if (cmd === 'TAB_NEXT' && perms.airMouse !== false) {
        bridge.sendAction({ action: 'TAB_NEXT' });
      } else if (cmd === 'TAB_PREV' && perms.airMouse !== false) {
        bridge.sendAction({ action: 'TAB_PREV' });
      }
    },
    [bridge.sendAction, privacy]
  );
  executeVoiceCommandRef.current = executeVoiceCommand;

  const handleCreateAccount = useCallback(
    async (newUser, enrolledPacket, syncThumbPhotos) => {
      const nextUsers = await upsertEnrolledUser(newUser);
      setUsers(nextUsers);
      await logSecurityEvent({
        type: 'ACCOUNT_CREATED',
        userName: newUser.name,
        detail: `Role=${newUser.role} | 4-Step Enrol (${newUser.faceRightHash || 'FR'}/${newUser.handLeftHash || 'HL'})`,
      });
      if (enrolledPacket) {
        bridge.sendAction(enrolledPacket, { queueIfDisconnected: true });
      }
      bridge.syncUserToPc(
        syncThumbPhotos ? { ...newUser, ...syncThumbPhotos } : newUser,
        { queueIfDisconnected: true }
      );
      setActiveUser(newUser);
      setEyewearTag('4-STEP VERIFIED');
      setGatewayTab('LOGIN');
    },
    [logSecurityEvent, bridge]
  );

  const handleLoginSuccess = useCallback(
    (profile, eyewearState) => {
      setActiveUser(profile);
      setEyewearTag(
        eyewearState === '4STEP_VERIFIED'
          ? '4-STEP VERIFIED'
          : eyewearState === 'WITH_GLASSES'
          ? 'WITH GLASSES'
          : 'BARE FACE'
      );
      setActiveMode(MODES[0]);
      bridge.syncUserToPc(profile, { queueIfDisconnected: true });
      bridge.sendAction(
        {
          action: 'BIOMETRIC_AUTH',
          user: profile.name,
          detail: '4-Step Face R/L + Hand R/L Verified',
        },
        { queueIfDisconnected: true }
      );
    },
    [bridge]
  );

  const handleLogout = useCallback(() => {
    setAdminOpen(false);
    privacy.clearBreach();
    setActiveUser(null);
    setGatewayTab('LOGIN');
  }, [privacy]);

  const handleDeleteUser = useCallback(
    async (userId) => {
      const nextUsers = await deleteEnrolledUser(userId);
      setUsers(nextUsers);
      bridge.sendAction({ action: 'DELETE_USER', userId });
      if (activeUser && activeUser.id === userId) {
        setAdminOpen(false);
        setActiveUser(null);
        setGatewayTab(nextUsers.length === 0 ? 'CREATE' : 'LOGIN');
      }
    },
    [activeUser, bridge]
  );

  const handleSyncAllToPc = useCallback(() => {
    let sent = 0;
    for (const u of usersRef.current) {
      bridge.syncUserToPc(u, { queueIfDisconnected: true });
      sent++;
    }
    return sent;
  }, [bridge]);

  const handleClearLogs = useCallback(async () => {
    const empty = await clearSecurityLogs();
    setSecurityLogs(empty);
  }, []);

  const handleEnrollFromAdmin = useCallback(() => {
    setAdminOpen(false);
    setActiveUser(null);
    setGatewayTab('CREATE');
  }, []);

  const perms = activeUser?.permissions || { airMouse: true, teleport: true, deskMute: true };
  const airMouseLocked = activeMode.id === 'PC_MOUSE' && perms.airMouse === false;
  const teleportLocked = activeMode.id === 'TELEPORT' && perms.teleport === false;
  const currentModeLocked = airMouseLocked || teleportLocked;

  const handleVisorMessage = useCallback(
    async (msg) => {
      if (!msg || !msg.type) return;

      if (msg.type === 'VOICE_STATUS') {
        if (typeof msg.available === 'boolean') setVoiceAvailable(msg.available);
        if (typeof msg.active === 'boolean') setVoiceActive(msg.active);
        if (msg.phrase) {
          setLastHeardPhrase(msg.phrase);
          if (msg.isFinal && recapListeningRef.current) {
            commsBridgeRef.current?.appendPostCallSummaryTurn(msg.phrase, 'RECAP');
            setRecapListening(false);
            return;
          }
          const callRunning = Boolean(
            commsBridgeRef.current?.isCallActiveSync?.() || commsBridgeRef.current?.callSession?.active
          );
          if (msg.isFinal && callRunning) {
            // Speaker switcher defaults to 'ME' ('YOU', right-aligned) unless user toggled [CALLER <-]
            commsBridgeRef.current.recordCallSpeechTurn(null, msg.phrase, 'MIC');
          }
        }
        return;
      }

      if (msg.type === 'VOICE_COMMAND') {
        executeVoiceCommand(msg.command, msg.phrase);
        return;
      }

      if (msg.type === 'HAND_FRAME') {
        const lm = msg.landmarks;
        if (Array.isArray(lm) && lm.length >= 21 && handStreakRef.current === 0) {
          const palmX = (lm[0][0] + lm[5][0] + lm[9][0] + lm[17][0]) / 4;
          const palmY = (lm[0][1] + lm[5][1] + lm[9][1] + lm[17][1]) / 4;
          const tipX = lm[8][0];
          const tipY = lm[8][1];
          const prevC = airCursorRef.current;
          const motionDelta = prevC ? Math.hypot(tipX - prevC.x, tipY - prevC.y) : 0;
          if (isInsideUpperFaceZone(palmX, palmY) && isInsideUpperFaceZone(tipX, tipY) && motionDelta < 0.015) {
            return;
          }
          if (prevC) {
            airCursorRef.current = {
              x: prevC.x * (1 - PALM_EMA_ALPHA) + palmX * PALM_EMA_ALPHA,
              y: prevC.y * (1 - PALM_EMA_ALPHA) + palmY * PALM_EMA_ALPHA,
            };
          }
        }
        handStreakRef.current = msg.confirmed ? 2 : handStreakRef.current + 1;
        if (handStreakRef.current < 2) {
          return;
        }
        if (handLostTimerRef.current) clearTimeout(handLostTimerRef.current);
        handLostTimerRef.current = setTimeout(() => {
          handStreakRef.current = 0;
          setHandDetected(false);
        }, 400);
        setHandDetected((prev) => (prev ? prev : true));
        return;
      }

      if (msg.type === 'HAND_LOST') {
        handStreakRef.current = 0;
        if (handLostTimerRef.current) {
          clearTimeout(handLostTimerRef.current);
          handLostTimerRef.current = null;
        }
        setHandDetected((prev) => (prev ? false : prev));
        return;
      }

      if (msg.type === 'GUARD_TELEMETRY') {
        privacy.handleVisorFaceCount(msg.faceCount ?? 1);
        return;
      }

      if (activeMode.id !== 'PC_MOUSE') return;
      if (activeUserRef.current?.permissions?.airMouse === false) return;

      if (msg.type === 'CURSOR') {
        const cursorAlpha = 0.65;
        const prev = airCursorRef.current;
        const smoothX = prev
          ? prev.x * (1 - cursorAlpha) + msg.x * cursorAlpha
          : msg.x;
        const smoothY = prev
          ? prev.y * (1 - cursorAlpha) + msg.y * cursorAlpha
          : msg.y;
        const coords = {
          x: Number(smoothX.toFixed(4)),
          y: Number(smoothY.toFixed(4)),
        };
        airCursorRef.current = coords;

        const now = Date.now();
        const prevSent = lastEmittedCursorRef.current || coords;
        const dxPx = (coords.x - prevSent.x) * 1920;
        const dyPx = (coords.y - prevSent.y) * 1080;
        if (now - lastCursorEmitAtRef.current >= 25 && (Math.hypot(dxPx, dyPx) >= 1.2 || !lastEmittedCursorRef.current)) {
          lastCursorEmitAtRef.current = now;
          lastEmittedCursorRef.current = coords;
          bridge.sendAction({
            action: 'CURSOR',
            x: coords.x,
            y: coords.y,
            dx: Math.round(dxPx),
            dy: Math.round(dyPx),
          });
        }
        if (now - lastCursorUiAtRef.current >= 250) {
          lastCursorUiAtRef.current = now;
          setAirCursor(coords);
        }
      } else if (msg.type === 'CLICK') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        showGestureLabel('SINGLE CLICK');
        bridge.sendAction({ action: 'CLICK' });
      } else if (msg.type === 'RIGHT_CLICK') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        showGestureLabel('RIGHT CLICK');
        bridge.sendAction({ action: 'RIGHT_CLICK' });
      } else if (msg.type === 'DRAG_START') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
        showGestureLabel('DRAG HOLD');
        bridge.sendAction({ action: 'DRAG_START' });
      } else if (msg.type === 'DRAG_END') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        showGestureLabel('DRAG DROP');
        bridge.sendAction({ action: 'DRAG_END' });
      } else if (msg.type === 'TAB_NEXT' || msg.type === 'TAB_PREV') {
        Haptics.selectionAsync().catch(() => {});
        showGestureLabel(msg.type);
        bridge.sendAction({ action: msg.type });
      } else if (msg.type === 'SCROLL') {
        showGestureLabel(`SCROLL ${msg.dy > 0 ? 'UP' : 'DN'}`);
        bridge.sendAction({ action: 'SCROLL', dy: msg.dy });
      } else if (msg.type === 'MEDIA_TOGGLE') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        showGestureLabel('MEDIA TOGGLE');
        bridge.sendAction({ action: 'MEDIA_TOGGLE' });
      } else if (msg.type === 'HAND_THROW') {
        if (activeUserRef.current?.permissions?.teleport === false) return;
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
        showGestureLabel('HAND THROW -> PASTE');
        let text = 'S.A.D. Hand-Throw Payload';
        try {
          const clip = await Clipboard.getStringAsync();
          if (clip && clip.trim()) text = clip.trim();
        } catch (_e) {}
        bridge.sendAction({ action: 'PASTE_TEXT', text, source: 'HAND_THROW' });
      }
    },
    [activeMode.id, bridge.sendAction, executeVoiceCommand, privacy, showGestureLabel]
  );

  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight || 24 : 44;
  const screenHeight = Dimensions.get('screen').height || winHeight;
  const inferredNavBar =
    Platform.OS === 'android'
      ? Math.max(0, Math.min(64, screenHeight - winHeight - topInset))
      : 20;
  const bottomClearance = Math.max(inferredNavBar, 32) + 28;
  const visorHeight = Math.max(200, Math.round(winHeight * 0.37));

  const visorStatusBadge = currentModeLocked
    ? '[AUTHORITY LOCKED BY PC ADMIN]'
    : activeMode.id === 'GUARD'
    ? privacy.presenceLabel
    : activeMode.id === 'PC_MOUSE'
    ? !handDetected
      ? 'NO HAND'
      : lastGestureLabel
      ? `HAND LOCKED • ${lastGestureLabel}`
      : 'HAND LOCKED'
    : privacy.gazeFacingLaptop
    ? 'TELEPORT // GAZE LOCKED ON PC'
    : 'TELEPORT // GAZE AWAY';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" backgroundColor={COLORS.bg} />

      {!activeUser ? (
        <BiometricGateway
          users={users}
          initialTab={gatewayTab}
          onCreateAccount={handleCreateAccount}
          onLoginSuccess={handleLoginSuccess}
          onAuthenticated={handleLoginSuccess}
          onDeleteUser={handleDeleteUser}
          onOpenSettings={() => setSettingsOpen(true)}
          onLogSecurityEvent={logSecurityEvent}
        />
      ) : (
        <>
          <BlurTargetView ref={blurTargetRef} style={styles.hudStage}>
            <ScrollView
              style={styles.hudScroll}
              contentContainerStyle={[
                styles.hudScrollContent,
                { paddingTop: topInset, paddingBottom: bottomClearance },
              ]}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <TopBridgeBar
                activeUser={activeUser}
                eyewearTag={eyewearTag}
                onOpenAdmin={() => setAdminOpen(true)}
                onOpenSettings={() => setSettingsOpen(true)}
                isAccessEnabled={isAccessEnabled}
                onLogout={handleLogout}
                address={bridge.address}
                onChangeAddress={bridge.setAddress}
                bridgeStatus={bridge.status}
                transportMode={bridge.transportMode}
                latencyMs={bridge.latencyMs}
                onToggleConnect={bridge.toggleConnection}
                activeMode={activeMode}
                frameTick={privacy.frameTick}
                isShieldActive={privacy.isShieldActive}
              />

              <SpatialVisor
                mode={activeMode.id}
                fps={activeMode.fps}
                authActive={false}
                authHighlightIndex={false}
                voiceEnabled={
                  Boolean(isAccessEnabled) &&
                  (voiceEnabled ||
                    recapListening ||
                    Boolean(commsBridge.callSession?.active && commsBridge.callSession?.callState === 'OFFHOOK'))
                }
                sensitivity={sensitivity}
                lastGestureLabel={lastGestureLabel}
                isShieldActive={privacy.isShieldActive || currentModeLocked}
                authorityLocked={currentModeLocked}
                statusBadgeText={visorStatusBadge}
                onVisorMessage={handleVisorMessage}
                onSendAction={bridge.sendAction}
                customHeightStyle={{ height: visorHeight }}
              >
                <DeskDoubleTapWave triggerId={deskTap.waveTriggerId} />
              </SpatialVisor>

              <ModeSegmentBar activeMode={activeMode} onSelectMode={setActiveMode} />

              <CallTranscriptCard
                callSession={commsBridge.callSession}
                lastCallSummaryRecord={commsBridge.lastCallSummaryRecord}
                callContacts={commsBridge.callContacts}
                activeSpeaker={commsBridge.activeSpeaker}
                recapListening={recapListening}
                onToggleSpeaker={commsBridge.toggleActiveSpeaker}
                onAddNoteTurn={commsBridge.recordCallSpeechTurn}
                onFinalizeCall={() => commsBridge.finalizeActiveCall()}
                onDismissSummary={commsBridge.dismissCallSummary}
                onSaveCallerName={commsBridge.saveContactLabel}
                onClearAll={handleClearAllComms}
                onToggleSpeakRecap={() => setRecapListening((v) => !v)}
                onAddPostCallSummary={(txt) =>
                  commsBridge.appendPostCallSummaryTurn(txt, 'MANUAL_SUMMARY')
                }
              />

              <NotificationHubCard
                notiGroups={commsBridge.notiGroups}
                onClearAll={handleClearAllComms}
                onFetchFullEmail={commsBridge.requestFullEmailFetch}
                gmailFetchStatus={commsBridge.gmailFetchStatus}
                pcConnected={bridge.isConnected}
              />

              <ModeActionDeck
                activeMode={activeMode}
                activeUser={activeUser}
                onSendAction={bridge.sendAction}
                simIndex={privacy.simIndex}
                onCyclePeekAway={privacy.cyclePeekAwaySimulation}
                radarEnabled={soundRadar.radarEnabled}
                dbLevel={soundRadar.dbLevel}
                normalizedLevel={soundRadar.normalizedLevel}
                onToggleRadar={soundRadar.toggleRadar}
                onTestKnock={soundRadar.triggerTestKnock}
                sensitivity={sensitivity}
                onSelectSensitivity={handleSelectSensitivity}
                airCursor={airCursor}
                lastGestureLabel={lastGestureLabel}
                gazeFacingLaptop={privacy.gazeFacingLaptop}
                onToggleGaze={() => privacy.setGazeFacingLaptop((v) => !v)}
                voiceEnabled={voiceEnabled}
                voiceAvailable={voiceAvailable}
                voiceActive={voiceActive || soundRadar.isMicListening || soundRadar.voiceCapturing}
                lastHeardPhrase={lastHeardPhrase}
                lastTriggeredCmd={lastTriggeredCmd}
                onToggleVoice={() => setVoiceEnabled((v) => !v)}
                onManualVoiceCommand={(cmd, phrase) =>
                  executeVoiceCommand(cmd, phrase, { isManualTap: true })
                }
                zDelta={deskTap.zDelta}
                tapState={deskTap.tapState}
                onTestDoubleTap={deskTap.simulateDoubleTap}
                lastPayload={bridge.lastPayload}
              />
            </ScrollView>
          </BlurTargetView>

          <PrivacyShutterOverlay
            visible={privacy.isShieldActive}
            reason={privacy.breachReason}
            blurTargetRef={blurTargetRef}
            onClear={privacy.clearBreach}
          />

          <AdminDashboardModal
            visible={adminOpen}
            onClose={() => setAdminOpen(false)}
            users={users}
            activeUser={activeUser}
            securityLogs={securityLogs}
            bridgeStatus={bridge.status}
            onDeleteUser={handleDeleteUser}
            onClearLogs={handleClearLogs}
            onEnrollNewUser={handleEnrollFromAdmin}
            onSyncAllToPc={handleSyncAllToPc}
            showGrantNotiAccess={
              commsBridge.hasNativeCommsModule && !commsBridge.notificationAccessEnabled
            }
            onGrantNotiAccess={commsBridge.openNotificationAccessSettings}
          />
        </>
      )}

      <PrivacySettingsModal
        visible={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        hasNativeCommsModule={commsBridge.hasNativeCommsModule}
        notificationAccessEnabled={commsBridge.notificationAccessEnabled}
        onOpenNotificationAccess={commsBridge.openNotificationAccessSettings}
      />

      {/* Floating "Knock! Knock!" Sound Radar Banner (zIndex: 9998) */}
      <SoundRadarBanner
        visible={soundRadar.knockAlertActive}
        source={soundRadar.lastTriggerSource}
      />

      {/* Acknowledged Alert Toast + Quick Privacy Control from Eclipse Radial ALERT Sector */}
      {ackAlertCard && (
        <View style={[styles.ackCard, { top: topInset + 10 }]}>
          <View style={styles.ackHead}>
            <Text style={styles.ackTitle}>{ackAlertCard.title}</Text>
            <TouchableOpacity onPress={() => setAckAlertCard(null)}>
              <Text style={styles.ackDismiss}>[OK]</Text>
            </TouchableOpacity>
          </View>
          <Text numberOfLines={2} style={styles.ackBody}>
            {ackAlertCard.body}
          </Text>
          {commsBridge.hasNativeCommsModule &&
            isAccessEnabled &&
            !commsBridge.notificationAccessEnabled && (
              <TouchableOpacity
                onPress={commsBridge.openNotificationAccessSettings}
                style={styles.grantNotiBtn}
                activeOpacity={0.8}
              >
                <Text style={styles.grantNotiBtnText}>[GRANT NOTI ACCESS]</Text>
              </TouchableOpacity>
            )}
          <PrivacyControlCard compact style={{ marginTop: 6 }} />
        </View>
      )}

      {/* Root-Level Eclipse Floating Bubble Overlay (VERY LAST child, zIndex & elevation 9999) */}
      <View pointerEvents="box-none" style={styles.orbRootOverlay}>
        <EclipseFloatingOrb
          hasAlert={Boolean(eclipseAlert)}
          alertId={eclipseAlert?.id || null}
          privacyLocked={!isAccessEnabled}
          onSelectMouse={handleOrbSelectMouse}
          onSelectProfile={handleOrbSelectProfile}
          onSelectAlert={handleOrbSelectAlert}
        />
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <PrivacyProvider>
      <SadAppShell />
    </PrivacyProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  orbRootOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
  },
  hudStage: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  hudScroll: {
    flex: 1,
  },
  hudScrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    gap: 8,
  },
  ackCard: {
    position: 'absolute',
    left: '6%',
    right: '6%',
    zIndex: 9990,
    elevation: 9990,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: '#FF6D00',
    borderRadius: 8,
    padding: 12,
    gap: 4,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  grantNotiBtn: {
    marginTop: 6,
    alignSelf: 'flex-start',
    backgroundColor: '#1F1711',
    borderWidth: 1.5,
    borderColor: '#FF6D00',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  grantNotiBtnText: {
    color: '#FF6D00',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  ackHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ackTitle: {
    color: '#FF6D00',
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  ackDismiss: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  ackBody: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
  },
});
