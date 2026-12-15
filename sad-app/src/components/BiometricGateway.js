import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Image,
  Platform,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView } from 'expo-camera';
import { WebView } from 'react-native-webview';
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { AVATAR_PRESETS, COLORS } from '../constants/theme';
import FaceRayTraceOverlay from './FaceRayTraceOverlay';
import HandSkeletonOverlay from './HandSkeletonOverlay';
import { SegmentedBar, TacticalBlock } from './TacticalBlock';
import { usePrivacy } from '../context/PrivacyContext';
import { useReliableCameraPermission } from '../hooks/useReliableCameraPermission';
import {
  extractMultiZoneFingerprint,
  matchDirectionalFace,
  matchDirectionalHand,
} from '../utils/biometricMath';
import { PALM_EMA_ALPHA, articulateHand21 } from '../utils/handSkeletonKinematics';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';
import { VISOR_HTML } from '../utils/visorHtml';

const FACE_MIN_CONFIDENCE = 0.58;
const HAND_MIN_CONFIDENCE = 0.58;
const NATIVE_FALLBACK_INTERVAL_MS = 900;

const LOGIN_STAGES = ['FACE_RIGHT', 'FACE_LEFT', 'HAND_RIGHT', 'HAND_LEFT'];

const STAGE_META = {
  FACE_RIGHT: {
    index: 1,
    short: '1:FR',
    title: 'STAGE 1/4 // FACE RIGHT',
    prompt: 'TURN FACE RIGHT',
    threshold: FACE_MIN_CONFIDENCE,
  },
  FACE_LEFT: {
    index: 2,
    short: '2:FL',
    title: 'STAGE 2/4 // FACE LEFT',
    prompt: 'TURN FACE LEFT',
    threshold: FACE_MIN_CONFIDENCE,
  },
  HAND_RIGHT: {
    index: 3,
    short: '3:HR',
    title: 'STAGE 3/4 // RIGHT HAND',
    prompt: 'RAISE RIGHT HAND',
    threshold: HAND_MIN_CONFIDENCE,
  },
  HAND_LEFT: {
    index: 4,
    short: '4:HL',
    title: 'STAGE 4/4 // LEFT HAND',
    prompt: 'RAISE LEFT HAND',
    threshold: HAND_MIN_CONFIDENCE,
  },
};

const ENROLL_STEPS = [
  {
    step: 1,
    slot: 'FACE_RIGHT',
    tag: 'FR',
    title: 'STEP 1/4 // FACE RIGHT',
    instruction: 'Turn your head slightly to the RIGHT and capture.',
    cta: 'CAPTURE FACE RIGHT',
  },
  {
    step: 2,
    slot: 'FACE_LEFT',
    tag: 'FL',
    title: 'STEP 2/4 // FACE LEFT',
    instruction: 'Turn your head slightly to the LEFT and capture.',
    cta: 'CAPTURE FACE LEFT',
  },
  {
    step: 3,
    slot: 'HAND_RIGHT',
    tag: 'HR',
    title: 'STEP 3/4 // RIGHT HAND',
    instruction: 'Raise your RIGHT hand clearly inside the visor.',
    cta: 'CAPTURE RIGHT HAND',
  },
  {
    step: 4,
    slot: 'HAND_LEFT',
    tag: 'HL',
    title: 'STEP 4/4 // LEFT HAND',
    instruction: 'Raise your LEFT hand clearly inside the visor.',
    cta: 'CAPTURE LEFT HAND',
  },
];

/**
 * 60 FPS GPU MediaPipe Biometric Gateway ("S.A.D. // BIOMETRIC GATEWAY"):
 * - Runs @mediapipe/tasks-vision (FaceLandmarker + HandLandmarker, runningMode: 'VIDEO') inside WebView
 *   so zero high-frequency takePictureAsync() camera shutter loop chokes the JS thread.
 * - Falls back cleanly to CameraView only if WebView camera fails.
 * - 100% hands-free 4-step auto-advance login -> automatic onAuthenticated(operator).
 */
function BiometricGateway({
  users,
  initialTab,
  onCreateAccount,
  onLoginSuccess,
  onAuthenticated,
  onDeleteUser,
  onOpenSettings,
  onLogSecurityEvent,
}) {
  const { isAccessEnabled, setAccessEnabled } = usePrivacy();
  const { hasCameraPermission: hasPermission, requestOrOpenSettings } =
    useReliableCameraPermission({ autoRequestWhen: isAccessEnabled });

  const defaultTab = users.length === 0 ? 'CREATE' : initialTab || 'LOGIN';
  const [tab, setTab] = useState(defaultTab);
  const [facing, setFacing] = useState('front');
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [mediapipeArmed, setMediapipeArmed] = useState(false);
  const [useNativeFallback, setUseNativeFallback] = useState(false);
  const [captureError, setCaptureError] = useState(null);
  const [visorRect, setVisorRect] = useState({ w: 320, h: 220 });

  const webViewRef = useRef(null);
  const cameraRef = useRef(null);
  const pendingSnapResolversRef = useRef({});
  const snapCounterRef = useRef(0);
  const isCapturingRef = useRef(false);
  const lastVerifyAttemptRef = useRef(0);
  const stageCooldownUntilRef = useRef(0);
  const lockTimerRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  const prevScanSigRef = useRef(null);
  const handCentroidEmaRef = useRef({ x: 0.5, y: 0.56, vx: 0, vy: 0 });
  const mountedRef = useRef(true);

  const [isCapturing, setIsCapturing] = useState(false);

  // 4-Step LOGIN state
  const [selectedUserId, setSelectedUserId] = useState(
    () => (users.find((u) => u.role === 'SUPER_ADMIN') || users[0])?.id || null
  );
  const [loginStage, setLoginStage] = useState('FACE_RIGHT');
  const [verifiedStages, setVerifiedStages] = useState([]);
  const [stageLockFlash, setStageLockFlash] = useState(false);
  const [loginFeedback, setLoginFeedback] = useState('TURN FACE RIGHT (MEDIAPIPE LIVE)');
  const [matchConfidence, setMatchConfidence] = useState(0);
  const [accessDeniedAlert, setAccessDeniedAlert] = useState(false);
  const [faceOverlayVisible, setFaceOverlayVisible] = useState(false);
  const [liveFaceBox, setLiveFaceBox] = useState(null);
  const [liveYawOffset, setLiveYawOffset] = useState(0);
  const [handOverlayVisible, setHandOverlayVisible] = useState(false);
  const [stageHandLandmarks, setStageHandLandmarks] = useState(null);
  const [stagePinchActive, setStagePinchActive] = useState(false);

  // 4-Step CREATE ACCOUNT Wizard state
  const [enrollStep, setEnrollStep] = useState(1);
  const [nameInput, setNameInput] = useState('');
  const [isAdminRole, setIsAdminRole] = useState(users.length === 0);

  const [faceRightUri, setFaceRightUri] = useState('');
  const [faceRightSig, setFaceRightSig] = useState(null);
  const [faceLeftUri, setFaceLeftUri] = useState('');
  const [faceLeftSig, setFaceLeftSig] = useState(null);
  const [handRightUri, setHandRightUri] = useState('');
  const [handRightSig, setHandRightSig] = useState(null);
  const [handLeftUri, setHandLeftUri] = useState('');
  const [handLeftSig, setHandLeftSig] = useState(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
      if (fallbackTimerRef.current) clearInterval(fallbackTimerRef.current);
    };
  }, []);

  // Auto-default to CREATE when empty; auto-select primary enrolled operator in LOGIN
  useEffect(() => {
    if (users.length === 0) {
      setTab('CREATE');
      setIsAdminRole(true);
      setSelectedUserId(null);
    } else if (!users.some((u) => u.id === selectedUserId)) {
      const primaryOp = users.find((u) => u.role === 'SUPER_ADMIN') || users[0];
      setSelectedUserId(primaryOp.id);
    }
  }, [users, selectedUserId]);

  useEffect(() => {
    if (initialTab && (users.length > 0 || initialTab === 'CREATE')) {
      setTab(initialTab);
    }
  }, [initialTab, users.length]);

  useEffect(() => {
    if (!isAccessEnabled || !hasPermission) {
      setIsCameraReady(false);
      setMediapipeArmed(false);
      setUseNativeFallback(false);
      setFaceOverlayVisible(false);
      setHandOverlayVisible(false);
      setStageHandLandmarks(null);
      return;
    }
    if (isCameraReady || useNativeFallback) return;
    const safety = setTimeout(() => {
      if (mountedRef.current && !isCameraReady) {
        setUseNativeFallback(true);
      }
    }, 5500);
    return () => clearTimeout(safety);
  }, [isAccessEnabled, hasPermission, isCameraReady, useNativeFallback]);

  // Push config into WebView whenever facing changes
  useEffect(() => {
    if (!webViewRef.current || useNativeFallback || !isCameraReady) return;
    const payload = JSON.stringify({
      mode: 'GUARD',
      fps: 30,
      facing,
      authActive: true,
      authHighlightIndex: true,
      voiceEnabled: false,
    });
    webViewRef.current.injectJavaScript(
      `window.setSadVisorConfig && window.setSadVisorConfig(${payload}); true;`
    );
  }, [facing, isCameraReady, useNativeFallback]);

  const handleEnableCameraAccess = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await requestOrOpenSettings();
    } catch (err) {
      setCaptureError(err?.message || String(err));
    }
  }, [requestOrOpenSettings]);

  const resetLoginFlow = useCallback(() => {
    if (lockTimerRef.current) {
      clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
    prevScanSigRef.current = null;
    handCentroidEmaRef.current = { x: 0.5, y: 0.56, vx: 0, vy: 0 };
    lastVerifyAttemptRef.current = 0;
    setLoginStage('FACE_RIGHT');
    setVerifiedStages([]);
    setStageLockFlash(false);
    setMatchConfidence(0);
    setAccessDeniedAlert(false);
    setFaceOverlayVisible(false);
    setLiveFaceBox(null);
    setLiveYawOffset(0);
    setHandOverlayVisible(false);
    setStageHandLandmarks(null);
    setStagePinchActive(false);
    setLoginFeedback('TURN FACE RIGHT (MEDIAPIPE LIVE)');
    stageCooldownUntilRef.current = 0;
  }, []);

  const handleSwitchTab = useCallback(
    (nextTab) => {
      Haptics.selectionAsync().catch(() => {});
      setCaptureError(null);
      setTab(nextTab);
      resetLoginFlow();
      if (nextTab === 'CREATE') {
        setEnrollStep(1);
      }
    },
    [resetLoginFlow]
  );

  const handleToggleFacing = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    setCaptureError(null);
    if (useNativeFallback) {
      setIsCameraReady(false);
    }
    setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
  }, [useNativeFallback]);

  const selectedProfile = users.find((u) => u.id === selectedUserId) || users[0] || null;

  /**
   * Captures a single instant JPEG frame from WebView <video> canvas (zero shutter click),
   * or falls back to CameraView.takePictureAsync ONLY if running in native fallback mode.
   */
  const captureFrameBase64 = useCallback(async () => {
    if (!useNativeFallback && webViewRef.current) {
      const snapRes = await new Promise((resolve) => {
        const reqId = `bio_${Date.now()}_${++snapCounterRef.current}`;
        const timer = setTimeout(() => {
          if (pendingSnapResolversRef.current[reqId]) {
            delete pendingSnapResolversRef.current[reqId];
            resolve({ dataUrl: '', descriptor: null });
          }
        }, 1200);
        pendingSnapResolversRef.current[reqId] = (payload) => {
          clearTimeout(timer);
          resolve(payload || { dataUrl: '', descriptor: null });
        };
        webViewRef.current.injectJavaScript(
          `window.captureSadSnapshot && window.captureSadSnapshot(${JSON.stringify(reqId)}, false); true;`
        );
      });
      const dataUrl = typeof snapRes === 'string' ? snapRes : snapRes?.dataUrl || '';
      const descriptor = typeof snapRes === 'object' ? snapRes?.descriptor || null : null;
      if (!dataUrl || !dataUrl.includes('base64,')) {
        throw new Error('Video stream snapshot returned empty frame.');
      }
      const b64 = dataUrl.split('base64,')[1];
      return { base64: b64, dataUrl, descriptor, uri: '', width: 240, height: 180 };
    }

    if (cameraRef.current) {
      const pic = await cameraRef.current.takePictureAsync({
        quality: 0.35,
        base64: true,
      });
      if (!pic?.base64) {
        throw new Error('Camera capture returned empty base64 data.');
      }
      return {
        base64: pic.base64,
        dataUrl: `data:image/jpeg;base64,${pic.base64}`,
        descriptor: null,
        uri: pic.uri || '',
        width: pic.width || 640,
        height: pic.height || 480,
      };
    }

    throw new Error('Camera optics are not initialized.');
  }, [useNativeFallback]);

  const persistCaptureFile = useCallback(async (frame) => {
    if (FileSystem.documentDirectory && frame.base64) {
      try {
        const destUri = `${FileSystem.documentDirectory}sad_${Date.now()}.jpg`;
        if (frame.uri) {
          await FileSystem.copyAsync({ from: frame.uri, to: destUri });
        } else {
          await FileSystem.writeAsStringAsync(destUri, frame.base64, {
            encoding: FileSystem.EncodingType.Base64,
          });
        }
        return destUri;
      } catch (_e) {}
    }
    return frame.uri || frame.dataUrl;
  }, []);

  const handleCaptureEnrollment = useCallback(
    async (slot, tag) => {
      if (slot === 'FACE_RIGHT' && !nameInput.trim()) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        setCaptureError('Please enter Operator Name first');
        return;
      }
      if (!isCameraReady || isCapturingRef.current) return;
      if (!isAccessEnabled || !hasPermission) {
        setCaptureError('Camera is not active or PHONE ACCESS is OFF.');
        return;
      }

      isCapturingRef.current = true;
      setIsCapturing(true);
      setCaptureError(null);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      try {
        const frame = await captureFrameBase64();
        const fp = extractMultiZoneFingerprint(
          frame.base64,
          frame.width,
          frame.height,
          tag || 'CAP',
          frame.descriptor || null
        );
        if (!fp) {
          throw new Error('Could not compute multi-zone biometric signature.');
        }

        const savedUri = await persistCaptureFile(frame);
        if (!mountedRef.current) return;

        setCaptureError(null);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

        if (slot === 'FACE_RIGHT') {
          setFaceRightUri(savedUri);
          setFaceRightSig(fp);
        } else if (slot === 'FACE_LEFT') {
          setFaceLeftUri(savedUri);
          setFaceLeftSig(fp);
        } else if (slot === 'HAND_RIGHT') {
          setHandRightUri(savedUri);
          setHandRightSig(fp);
        } else if (slot === 'HAND_LEFT') {
          setHandLeftUri(savedUri);
          setHandLeftSig(fp);
        }
      } catch (err) {
        if (mountedRef.current) {
          setCaptureError(err?.message || String(err));
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        }
      } finally {
        isCapturingRef.current = false;
        if (mountedRef.current) setIsCapturing(false);
      }
    },
    [isCameraReady, isAccessEnabled, hasPermission, nameInput, captureFrameBase64, persistCaptureFile]
  );

  const handleSaveOperatorAccount = useCallback(async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setCaptureError('Please enter your Operator Name in Step 1 before saving.');
      return;
    }
    if (!faceRightUri || !faceRightSig || !faceLeftUri || !faceLeftSig) {
      setCaptureError('Face Right and Face Left captures are required.');
      return;
    }
    if (!handRightUri || !handRightSig || !handLeftUri || !handLeftSig) {
      setCaptureError('Right Hand and Left Hand captures are required.');
      return;
    }

    isCapturingRef.current = true;
    setIsCapturing(true);
    setCaptureError(null);

    try {
      const uid = `usr-${Date.now()}`;
      const role = users.length === 0 || isAdminRole ? 'SUPER_ADMIN' : 'OPERATOR';
      const defaultPreset = AVATAR_PRESETS[0];

      const [frUrl, flUrl, hrUrl, hlUrl] = await Promise.all([
        readPhotoUriAsDataUrl(faceRightUri),
        readPhotoUriAsDataUrl(faceLeftUri),
        readPhotoUriAsDataUrl(handRightUri),
        readPhotoUriAsDataUrl(handLeftUri),
      ]);

      const faceRightHash = faceRightSig.faceCenterHash;
      const faceLeftHash = faceLeftSig.faceCenterHash;
      const handRightHash = handRightSig.handEdgeHash;
      const handLeftHash = handLeftSig.handEdgeHash;

      const newUser = {
        id: uid,
        name: cleanName,
        role,
        avatarIcon: defaultPreset.icon,
        avatarLabel: defaultPreset.label,
        avatarPhoto: faceRightUri,
        faceRightHash,
        faceLeftHash,
        handRightHash,
        handLeftHash,
        faceRightSig,
        faceLeftSig,
        handRightSig,
        handLeftSig,
        faceRightPhoto: faceRightUri,
        faceLeftPhoto: faceLeftUri,
        handRightPhoto: handRightUri,
        handLeftPhoto: handLeftUri,
        faceWithoutGlasses: faceRightSig,
        faceWithGlasses: faceLeftSig,
        leftIndexSignature: handLeftSig,
        rightIndexSignature: handRightSig,
        faceBarePhoto: faceRightUri,
        faceGlassesPhoto: faceLeftUri,
        leftIndexPhoto: handLeftUri,
        rightIndexPhoto: handRightUri,
        permissions: {
          airMouse: true,
          teleport: true,
          deskMute: true,
          admin: role === 'SUPER_ADMIN',
        },
        createdAt: new Date().toISOString(),
      };

      const enrolledPacket = {
        action: 'BIOMETRIC_ENROLLED',
        userId: uid,
        name: cleanName,
        role,
        thumbnail: frUrl,
        faceRightHash,
        faceLeftHash,
        handRightHash,
        handLeftHash,
        faceHash: faceRightHash,
        faceCenterHash: faceRightHash,
        eyeBandEnergy: faceRightSig.eyeBandEnergy,
        skinDistribution: faceRightSig.skinDistribution,
        handEdgeHash: handRightHash,
        createdAt: newUser.createdAt,
      };

      const syncThumbPhotos = {
        avatarPhoto: frUrl,
        faceRightPhoto: frUrl,
        faceLeftPhoto: flUrl,
        handRightPhoto: hrUrl,
        handLeftPhoto: hlUrl,
        faceBarePhoto: frUrl,
        faceGlassesPhoto: flUrl,
        leftIndexPhoto: hlUrl,
        rightIndexPhoto: hrUrl,
      };

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      await onCreateAccount(newUser, enrolledPacket, syncThumbPhotos);

      if (mountedRef.current) {
        setNameInput('');
        setEnrollStep(1);
        setFaceRightUri('');
        setFaceRightSig(null);
        setFaceLeftUri('');
        setFaceLeftSig(null);
        setHandRightUri('');
        setHandRightSig(null);
        setHandLeftUri('');
        setHandLeftSig(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setCaptureError(err?.message || String(err));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      }
    } finally {
      isCapturingRef.current = false;
      if (mountedRef.current) setIsCapturing(false);
    }
  }, [
    nameInput,
    faceRightUri,
    faceRightSig,
    faceLeftUri,
    faceLeftSig,
    handRightUri,
    handRightSig,
    handLeftUri,
    handLeftSig,
    users.length,
    isAdminRole,
    onCreateAccount,
  ]);

  const verifySingleSnapshotForStage = useCallback(
    async (isManual = false, mpHints = null) => {
      if (
        tab !== 'LOGIN' ||
        !selectedProfile ||
        !isAccessEnabled ||
        !hasPermission ||
        !isCameraReady
      ) {
        return;
      }
      if (isCapturingRef.current) return;
      if (!isManual && Date.now() < stageCooldownUntilRef.current) return;

      isCapturingRef.current = true;
      lastVerifyAttemptRef.current = Date.now();
      if (isManual) {
        setIsCapturing(true);
        setCaptureError(null);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }

      const stage = loginStage;
      const meta = STAGE_META[stage];
      let tempUri = '';

      try {
        const frame = await captureFrameBase64();
        tempUri = frame.uri || '';

        const fp = extractMultiZoneFingerprint(
          frame.base64,
          frame.width,
          frame.height,
          stage.startsWith('FACE') ? 'LF' : 'HAND',
          frame.descriptor || mpHints?.descriptor || null
        );
        if (!mountedRef.current || !fp) return;
        const prevSig = prevScanSigRef.current;
        prevScanSigRef.current = fp;

        const isFaceStage = stage === 'FACE_RIGHT' || stage === 'FACE_LEFT';

        if (isFaceStage) {
          const targetSig =
            stage === 'FACE_RIGHT'
              ? selectedProfile.faceRightSig || selectedProfile.faceWithoutGlasses
              : selectedProfile.faceLeftSig ||
                selectedProfile.faceWithGlasses ||
                selectedProfile.faceWithoutGlasses;

          const res = matchDirectionalFace(fp, targetSig, meta.threshold);
          const pct = Math.round((res.confidence || 0) * 100);
          setMatchConfidence(res.confidence || 0);

          if (res.isWallOrEmpty && (!mpHints || mpHints.faceCount === 0)) {
            setFaceOverlayVisible(false);
            setAccessDeniedAlert(true);
            setLoginFeedback(`ACCESS DENIED — BIOMETRIC MISMATCH (${pct}%)`);
            return;
          }

          setFaceOverlayVisible(true);

          if (res.matched) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            setAccessDeniedAlert(false);
            setStageLockFlash(true);
            setVerifiedStages((prev) => (prev.includes(stage) ? prev : [...prev, stage]));

            const nextStage = stage === 'FACE_RIGHT' ? 'FACE_LEFT' : 'HAND_RIGHT';
            const nextMeta = STAGE_META[nextStage];
            setLoginFeedback(`${meta.prompt} • VERIFIED (${pct}%) -> ${nextMeta.prompt}`);
            stageCooldownUntilRef.current = Date.now() + 450;

            if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
            lockTimerRef.current = setTimeout(() => {
              if (!mountedRef.current) return;
              setStageLockFlash(false);
              setLoginStage(nextStage);
              if (nextStage === 'HAND_RIGHT') {
                setFaceOverlayVisible(false);
              }
            }, 360);
          } else if (pct < 55) {
            setStageLockFlash(false);
            setAccessDeniedAlert(true);
            setLoginFeedback(`ACCESS DENIED — BIOMETRIC MISMATCH (${pct}%)`);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
            onLogSecurityEvent({
              type: 'LOGIN_FAILED',
              userName: selectedProfile.name,
              detail: `${stage} biometric mismatch (${pct}%)`,
            });
          } else {
            setStageLockFlash(false);
            setAccessDeniedAlert(false);
            setLoginFeedback(`${meta.prompt} • ${pct}% (NEED 58%)`);
          }
        } else {
          // HAND_RIGHT or HAND_LEFT stage
          const targetSig =
            stage === 'HAND_RIGHT'
              ? selectedProfile.handRightSig ||
                selectedProfile.rightIndexSignature ||
                selectedProfile.leftIndexSignature
              : selectedProfile.handLeftSig ||
                selectedProfile.leftIndexSignature ||
                selectedProfile.rightIndexSignature;

          const res = matchDirectionalHand(fp, targetSig, selectedProfile, meta.threshold, prevSig);
          const pct = Math.round((res.confidence || 0) * 100);
          setMatchConfidence(res.confidence || 0);
          setFaceOverlayVisible(false);

          const hasLiveMediaPipeHand = Boolean(mpHints && mpHints.handDetected);

          if (res.isWallOrEmpty && !hasLiveMediaPipeHand) {
            setHandOverlayVisible(false);
            setStageHandLandmarks(null);
            setAccessDeniedAlert(true);
            setLoginFeedback(`ACCESS DENIED — BIOMETRIC MISMATCH (${pct}%)`);
            return;
          }

          if (res.faceOnlyBlocked && !hasLiveMediaPipeHand) {
            setHandOverlayVisible(false);
            setStageHandLandmarks(null);
            setAccessDeniedAlert(true);
            setLoginFeedback(`${meta.prompt} — FACE ALONE BLOCKED`);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
            onLogSecurityEvent({
              type: 'LOGIN_FAILED',
              userName: selectedProfile.name,
              detail: `${stage} face-only frame blocked`,
            });
            return;
          }

          // In native fallback mode without live MediaPipe landmarks, animate centroid skeleton
          if (useNativeFallback) {
            const handAlive = Boolean(res.handPresent || res.matched);
            setHandOverlayVisible(handAlive);
            if (handAlive) {
              const rawC = res.trackedCentroid || { x: 0.5, y: 0.56 };
              const prevEma = handCentroidEmaRef.current;
              const nx = prevEma.x * (1 - PALM_EMA_ALPHA) + rawC.x * PALM_EMA_ALPHA;
              const ny = prevEma.y * (1 - PALM_EMA_ALPHA) + rawC.y * PALM_EMA_ALPHA;
              const vx = nx - prevEma.x;
              const vy = ny - prevEma.y;
              handCentroidEmaRef.current = { x: nx, y: ny, vx, vy };
              setStageHandLandmarks(
                articulateHand21({
                  palmX: nx,
                  palmY: ny,
                  vx,
                  vy,
                  side: stage === 'HAND_RIGHT' ? 'Right' : 'Left',
                })
              );
            } else {
              setStageHandLandmarks(null);
            }
          }

          if (res.matched) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            setAccessDeniedAlert(false);
            setStageLockFlash(true);
            setVerifiedStages((prev) => (prev.includes(stage) ? prev : [...prev, stage]));

            if (stage === 'HAND_RIGHT') {
              setLoginFeedback(`RIGHT HAND VERIFIED (${pct}%) -> RAISE LEFT HAND`);
              stageCooldownUntilRef.current = Date.now() + 360;
              if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
              lockTimerRef.current = setTimeout(() => {
                if (!mountedRef.current) return;
                setStageLockFlash(false);
                setHandOverlayVisible(false);
                setStageHandLandmarks(null);
                setLoginStage('HAND_LEFT');
              }, 320);
            } else {
              setLoginFeedback(`4/4 VERIFIED (${pct}%) -> UNLOCKING HUD`);
              onLogSecurityEvent({
                type: 'LOGIN_4STEP_VERIFIED',
                userName: selectedProfile.name,
                detail: `4-Step Face R/L + Hand R/L Verified (${pct}%)`,
              });
              const unlockCb = onAuthenticated || onLoginSuccess;
              if (unlockCb) {
                unlockCb(selectedProfile, '4STEP_VERIFIED');
              }
            }
          } else if (pct < 55 && !hasLiveMediaPipeHand) {
            setAccessDeniedAlert(true);
            setLoginFeedback(`ACCESS DENIED — BIOMETRIC MISMATCH (${pct}%)`);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
            onLogSecurityEvent({
              type: 'LOGIN_FAILED',
              userName: selectedProfile.name,
              detail: `${stage} hand mismatch (${pct}%)`,
            });
          } else {
            setAccessDeniedAlert(false);
            setLoginFeedback(`${meta.prompt} • ${pct}% (NEED 58%)`);
          }
        }
      } catch (err) {
        if (mountedRef.current && isManual) {
          setCaptureError(err?.message || String(err));
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        }
      } finally {
        if (tempUri) {
          FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => {});
        }
        isCapturingRef.current = false;
        if (mountedRef.current && isManual) {
          setIsCapturing(false);
        }
      }
    },
    [
      tab,
      selectedProfile,
      isAccessEnabled,
      hasPermission,
      isCameraReady,
      loginStage,
      useNativeFallback,
      captureFrameBase64,
      onLogSecurityEvent,
      onLoginSuccess,
      onAuthenticated,
    ]
  );

  // Incoming 30-60 FPS WebView GPU MediaPipe handler (ZERO shutter loop)
  const handleWebViewMessage = useCallback(
    (event) => {
      try {
        const msg = JSON.parse(event.nativeEvent.data);
        if (!msg || !msg.type) return;

        if (msg.type === 'CAMERA_READY') {
          setIsCameraReady(true);
          setUseNativeFallback(false);
          return;
        }
        if (msg.type === 'MEDIAPIPE_READY') {
          setMediapipeArmed(true);
          return;
        }
        if (msg.type === 'CAMERA_ERROR') {
          setUseNativeFallback(true);
          return;
        }
        if (msg.type === 'SNAPSHOT_CAPTURED' && msg.reqId) {
          const resolver = pendingSnapResolversRef.current[msg.reqId];
          if (resolver) {
            delete pendingSnapResolversRef.current[msg.reqId];
            resolver({ dataUrl: msg.dataUrl || '', descriptor: msg.descriptor || null });
          }
          return;
        }
        if (msg.type === 'BIOMETRIC_FRAME') {
          const faceCount = msg.faceCount ?? 0;
          const handLive = Boolean(msg.handDetected && Array.isArray(msg.landmarks) && msg.landmarks.length === 21);
          const frameYaw = typeof msg.yawAngle === 'number'
            ? msg.yawAngle
            : (typeof msg.yawOffset === 'number' ? msg.yawOffset : 0);

          const smoothBox = (prevBox, nb) => {
            if (!nb) return prevBox;
            if (!prevBox) return nb;
            return {
              x1: prevBox.x1 * 0.45 + nb.x1 * 0.55,
              y1: prevBox.y1 * 0.45 + nb.y1 * 0.55,
              x2: prevBox.x2 * 0.45 + nb.x2 * 0.55,
              y2: prevBox.y2 * 0.45 + nb.y2 * 0.55,
              cx: (typeof prevBox.cx === 'number' && typeof nb.cx === 'number')
                ? prevBox.cx * 0.45 + nb.cx * 0.55
                : (nb.cx ?? ((nb.x1 + nb.x2) * 0.5)),
              cy: (typeof prevBox.cy === 'number' && typeof nb.cy === 'number')
                ? prevBox.cy * 0.45 + nb.cy * 0.55
                : (nb.cy ?? ((nb.y1 + nb.y2) * 0.5)),
              w: nb.w ?? (nb.x2 - nb.x1),
              h: nb.h ?? (nb.y2 - nb.y1),
            };
          };

          if (tab === 'CREATE') {
            if (enrollStep <= 2) {
              setFaceOverlayVisible(faceCount > 0);
              if (faceCount > 0) {
                setLiveFaceBox((prevBox) => smoothBox(prevBox, msg.faceBox));
                setLiveYawOffset((prev) => prev * 0.42 + frameYaw * 0.58);
              } else {
                setLiveFaceBox(null);
                setLiveYawOffset(0);
              }
              setHandOverlayVisible(false);
              setStageHandLandmarks(null);
            } else {
              setFaceOverlayVisible(false);
              setHandOverlayVisible(handLive);
              setStageHandLandmarks(handLive ? msg.landmarks : null);
              setStagePinchActive(Boolean(msg.pinchActive));
            }
            return;
          }

          if (tab === 'LOGIN' && selectedProfile) {
            const isFaceStep = loginStage === 'FACE_RIGHT' || loginStage === 'FACE_LEFT';
            const now = Date.now();

            if (isFaceStep) {
              setHandOverlayVisible(false);
              setStageHandLandmarks(null);
              if (faceCount > 0) {
                setFaceOverlayVisible(true);
                setLiveFaceBox((prevBox) => smoothBox(prevBox, msg.faceBox));
                setLiveYawOffset((prev) => prev * 0.42 + frameYaw * 0.58);
                if (!isCapturingRef.current && now - lastVerifyAttemptRef.current >= 650) {
                  verifySingleSnapshotForStage(false, msg);
                }
              } else {
                setFaceOverlayVisible(false);
                setLiveFaceBox(null);
                setLiveYawOffset(0);
              }
            } else {
              // Stages 3 & 4: real 21-pt MediaPipe HandLandmarker streamed at 30-60 FPS
              setFaceOverlayVisible(false);
              setHandOverlayVisible(handLive);
              setStageHandLandmarks(handLive ? msg.landmarks : null);
              setStagePinchActive(Boolean(msg.pinchActive));

              if (handLive) {
                if (!isCapturingRef.current && now - lastVerifyAttemptRef.current >= 580) {
                  verifySingleSnapshotForStage(false, msg);
                }
              } else if (faceCount > 0 && now - lastVerifyAttemptRef.current >= 900) {
                lastVerifyAttemptRef.current = now;
                setAccessDeniedAlert(true);
                setLoginFeedback(`${STAGE_META[loginStage].prompt} — FACE ALONE BLOCKED`);
              }
            }
          }
        }
      } catch (_err) {}
    },
    [tab, enrollStep, selectedProfile, loginStage, verifySingleSnapshotForStage]
  );

  // Native Fallback scan timer ONLY runs if WebView camera fell back to <CameraView />
  useEffect(() => {
    if (fallbackTimerRef.current) {
      clearInterval(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }

    if (
      !useNativeFallback ||
      tab !== 'LOGIN' ||
      !selectedProfile ||
      !isAccessEnabled ||
      !hasPermission ||
      !isCameraReady
    ) {
      return;
    }

    fallbackTimerRef.current = setInterval(() => {
      if (!isCapturingRef.current) {
        verifySingleSnapshotForStage(false, null);
      }
    }, NATIVE_FALLBACK_INTERVAL_MS);

    return () => {
      if (fallbackTimerRef.current) {
        clearInterval(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
  }, [
    useNativeFallback,
    tab,
    selectedProfile,
    isAccessEnabled,
    hasPermission,
    isCameraReady,
    verifySingleSnapshotForStage,
  ]);

  const activeStageMeta = STAGE_META[loginStage];
  const isFaceLoginStage = loginStage === 'FACE_RIGHT' || loginStage === 'FACE_LEFT';

  const currentEnrollCfg = ENROLL_STEPS[enrollStep - 1] || ENROLL_STEPS[0];
  const enrollUriMap = {
    1: faceRightUri,
    2: faceLeftUri,
    3: handRightUri,
    4: handLeftUri,
  };
  const enrollSigMap = {
    1: faceRightSig,
    2: faceLeftSig,
    3: handRightSig,
    4: handLeftSig,
  };
  const activeStepUri = enrollUriMap[enrollStep];
  const activeStepSig = enrollSigMap[enrollStep];

  const visorBadge = !isAccessEnabled
    ? 'PRIVACY LOCK: ACCESS CUT'
    : !hasPermission
    ? 'CAMERA ACCESS REQUIRED'
    : !isCameraReady
    ? 'INITIALIZING MEDIAPIPE...'
    : accessDeniedAlert
    ? 'ACCESS DENIED // MISMATCH'
    : tab === 'LOGIN'
    ? activeStageMeta.title
    : currentEnrollCfg.title;

  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight || 24 : 44;

  return (
    <View style={[styles.root, { paddingTop: topInset }]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>[+] S.A.D. // BIOMETRIC GATEWAY</Text>
        {onOpenSettings && (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onOpenSettings();
            }}
            style={[
              styles.headerGearBtn,
              !isAccessEnabled && { borderColor: COLORS.alert },
            ]}
            accessibilityLabel="Privacy and System Settings"
          >
            <Ionicons
              name="settings-outline"
              size={14}
              color={isAccessEnabled ? COLORS.accent : COLORS.alert}
            />
          </TouchableOpacity>
        )}
      </View>

      <View style={styles.tabBar}>
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => handleSwitchTab('LOGIN')}
          style={[styles.tabBtn, tab === 'LOGIN' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'LOGIN' && styles.tabTextActive]}>
            [LOGIN] ({users.length})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => handleSwitchTab('CREATE')}
          style={[styles.tabBtn, tab === 'CREATE' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'CREATE' && styles.tabTextActive]}>
            [CREATE ACCOUNT]
          </Text>
        </TouchableOpacity>
      </View>

      {/* GPU MediaPipe WebView Visor (with automatic CameraView fallback) */}
      <View style={styles.visorWrap}>
        <View style={styles.visorShadow} pointerEvents="none" />
        <View
          onLayout={(e) => {
            setVisorRect({
              w: e.nativeEvent.layout.width,
              h: e.nativeEvent.layout.height,
            });
          }}
          style={[
            styles.visorShell,
            (!isAccessEnabled || captureError || accessDeniedAlert) && {
              borderColor: COLORS.alert,
            },
            stageLockFlash && { borderColor: '#10B981' },
          ]}
        >
          {!isAccessEnabled ? (
            <View style={styles.permCard}>
              <Text style={[styles.permTitle, { color: COLORS.alert }]}>
                [+] PRIVACY LOCK // CAMERA OFF
              </Text>
              <Text style={styles.permSub}>
                Enable PHONE ACCESS in Settings or below to power on camera optics.
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => setAccessEnabled(true)}
                style={styles.enableCamBtn}
              >
                <Text style={styles.enableCamText}>[ENABLE PHONE ACCESS]</Text>
              </TouchableOpacity>
            </View>
          ) : !hasPermission ? (
            <View style={styles.permCard}>
              <Text style={styles.permTitle}>[+] CAMERA ACCESS REQUIRED</Text>
              <Text style={styles.permSub}>
                Grant camera access for 4-step face & hand biometric verification.
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={handleEnableCameraAccess}
                style={styles.enableCamBtn}
              >
                <Text style={styles.enableCamText}>[ENABLE CAMERA ACCESS]</Text>
              </TouchableOpacity>
            </View>
          ) : useNativeFallback ? (
            <CameraView
              key={`${tab}-${facing}-native`}
              ref={cameraRef}
              facing={facing}
              animateShutter={false}
              onCameraReady={() => setIsCameraReady(true)}
              style={StyleSheet.absoluteFill}
            />
          ) : (
            <WebView
              ref={webViewRef}
              source={{ html: VISOR_HTML, baseUrl: 'https://localhost' }}
              originWhitelist={['*']}
              mediaPlaybackRequiresUserAction={false}
              allowsInlineMediaPlayback={true}
              javaScriptEnabled={true}
              domStorageEnabled={true}
              mixedContentMode="always"
              scrollEnabled={false}
              bounces={false}
              overScrollMode="never"
              onLoadEnd={() => {
                if (webViewRef.current) {
                  const payload = JSON.stringify({
                    mode: 'GUARD',
                    fps: 30,
                    facing,
                    authActive: true,
                    authHighlightIndex: true,
                    voiceEnabled: false,
                  });
                  webViewRef.current.injectJavaScript(
                    `window.setSadVisorConfig && window.setSadVisorConfig(${payload}); true;`
                  );
                }
              }}
              onMessage={handleWebViewMessage}
              style={StyleSheet.absoluteFill}
            />
          )}

          {/* J.A.R.V.I.S. 32-Vertex 3D Face Topology Overlay ONLY inside BiometricGateway (strict presence gate) */}
          {((tab === 'CREATE' && enrollStep <= 2 && faceOverlayVisible) ||
            (tab === 'LOGIN' && isFaceLoginStage && faceOverlayVisible)) &&
            isAccessEnabled &&
            hasPermission &&
            isCameraReady && (
              <FaceRayTraceOverlay
                width={visorRect.w}
                height={visorRect.h}
                visible={true}
                faceBox={liveFaceBox}
                yawOffset={liveYawOffset}
                scanKey={`${tab}-${enrollStep}-${loginStage}`}
                direction={
                  tab === 'CREATE'
                    ? enrollStep === 1
                      ? 'RIGHT'
                      : 'LEFT'
                    : loginStage === 'FACE_RIGHT'
                    ? 'RIGHT'
                    : 'LEFT'
                }
                locked={tab === 'CREATE' ? Boolean(activeStepUri) : stageLockFlash}
                mismatch={tab === 'LOGIN' && accessDeniedAlert}
              />
            )}

          {/* Stages 3 & 4 Live 21-Point MediaPipe Hand Skeleton (strict hand presence gate) */}
          {((tab === 'LOGIN' && !isFaceLoginStage && handOverlayVisible) ||
            (tab === 'CREATE' && enrollStep >= 3 && (handOverlayVisible || Boolean(activeStepUri)))) &&
            isAccessEnabled &&
            hasPermission &&
            isCameraReady && (
              <HandSkeletonOverlay
                width={visorRect.w}
                height={visorRect.h}
                handDetected={true}
                landmarks={stageHandLandmarks}
                pinchActive={stagePinchActive}
                alertMode={tab === 'LOGIN' && accessDeniedAlert}
              />
            )}

          <View pointerEvents="box-none" style={styles.visorOverlayTop}>
            <View
              style={[
                styles.visorBadgePill,
                accessDeniedAlert && { borderColor: COLORS.alert },
                stageLockFlash && { borderColor: '#10B981' },
              ]}
            >
              <View
                style={[
                  styles.visorDot,
                  {
                    backgroundColor: !isAccessEnabled || accessDeniedAlert
                      ? COLORS.alert
                      : stageLockFlash
                      ? '#10B981'
                      : isCameraReady
                      ? COLORS.accent
                      : COLORS.amber,
                  },
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.visorBadgeText,
                  accessDeniedAlert && { color: COLORS.alert },
                  stageLockFlash && { color: '#10B981' },
                ]}
              >
                {visorBadge}
              </Text>
            </View>
          </View>

          {isAccessEnabled && hasPermission && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={handleToggleFacing}
              style={styles.facingPill}
            >
              <Text style={styles.facingText}>[CAM: {facing.toUpperCase()}]</Text>
            </TouchableOpacity>
          )}

          {tab === 'LOGIN' && selectedProfile && isAccessEnabled && hasPermission && (
            <View
              pointerEvents="none"
              style={[
                styles.confidencePill,
                accessDeniedAlert && { borderColor: COLORS.alert },
                stageLockFlash && { borderColor: '#10B981' },
              ]}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="tail"
                style={[
                  styles.confidenceText,
                  accessDeniedAlert && { color: COLORS.alert },
                  stageLockFlash && { color: '#10B981' },
                ]}
              >
                {isCameraReady
                  ? `MATCH: ${Math.round(matchConfidence * 100)}% • LIVE TRACKING`
                  : 'INITIALIZING...'}
              </Text>
            </View>
          )}
        </View>
      </View>

      {captureError && (
        <View style={styles.errorBanner}>
          <View style={styles.errorTextWrap}>
            <Text style={styles.errorTitle}>[CAPTURE ERROR]</Text>
            <Text style={styles.errorMsg}>{captureError}</Text>
          </View>
          <TouchableOpacity onPress={() => setCaptureError(null)} style={styles.errorDismissBtn}>
            <Text style={styles.errorDismissText}>[DISMISS]</Text>
          </TouchableOpacity>
        </View>
      )}

      <ScrollView
        style={styles.panelScroll}
        contentContainerStyle={styles.panelContent}
        keyboardShouldPersistTaps="handled"
      >
        {tab === 'LOGIN' ? (
          users.length === 0 ? (
            <TacticalBlock borderColor={COLORS.amber} padding={14}>
              <Text style={styles.blockTitle}>NO ENROLLED OPERATORS</Text>
              <Text style={styles.blockSub}>
                Complete 4-Step Biometric Enrollment (Face R/L + Hand R/L) in [CREATE ACCOUNT].
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => handleSwitchTab('CREATE')}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>OPEN [CREATE ACCOUNT]</Text>
              </TouchableOpacity>
            </TacticalBlock>
          ) : (
            <TacticalBlock borderColor={accessDeniedAlert ? COLORS.alert : COLORS.border} padding={12}>
              <Text style={styles.sectionLabel}>ENROLLED REAL OPERATORS</Text>
              <View style={styles.operatorList}>
                {users.map((u) => {
                  const active = selectedProfile?.id === u.id;
                  return (
                    <View
                      key={u.id}
                      style={[styles.operatorRow, active && styles.operatorRowActive]}
                    >
                      <TouchableOpacity
                        activeOpacity={0.82}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setSelectedUserId(u.id);
                          resetLoginFlow();
                        }}
                        style={styles.operatorSelectArea}
                      >
                        {u.avatarPhoto ? (
                          <Image source={{ uri: u.avatarPhoto }} style={styles.avatarThumbSm} />
                        ) : (
                          <Text style={styles.avatarEmoji}>{u.avatarIcon || '⚡'}</Text>
                        )}
                        <View style={{ flex: 1 }}>
                          <Text
                            numberOfLines={1}
                            style={[styles.profileName, active && { color: COLORS.accent }]}
                          >
                            {u.name}
                          </Text>
                          <Text style={styles.profileRole}>{u.role}</Text>
                        </View>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
                          if (onDeleteUser) onDeleteUser(u.id);
                        }}
                        style={styles.deleteOpBtn}
                      >
                        <Text style={styles.deleteOpText}>[DELETE]</Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
              </View>

              {/* 4-Stage Progress Pills */}
              <View style={styles.stageChipRow}>
                {LOGIN_STAGES.map((stKey) => {
                  const m = STAGE_META[stKey];
                  const done = verifiedStages.includes(stKey);
                  const active = loginStage === stKey;
                  return (
                    <View
                      key={stKey}
                      style={[
                        styles.stageChip,
                        active && styles.stageChipActive,
                        done && styles.stageChipDone,
                      ]}
                    >
                      <Text
                        style={[
                          styles.stageChipText,
                          active && { color: COLORS.amber },
                          done && { color: '#10B981' },
                        ]}
                      >
                        {done ? `${m.short} ✓` : m.short}
                      </Text>
                    </View>
                  );
                })}
              </View>

              <View
                style={[
                  styles.statusBox,
                  accessDeniedAlert && { borderColor: COLORS.alert, backgroundColor: '#251518' },
                  stageLockFlash && { borderColor: '#10B981', backgroundColor: '#112620' },
                ]}
              >
                <Text
                  style={[
                    styles.statusMain,
                    accessDeniedAlert && { color: COLORS.alert },
                    stageLockFlash && { color: '#10B981' },
                  ]}
                >
                  {activeStageMeta.title} // {activeStageMeta.prompt}
                </Text>
                <Text
                  style={[
                    styles.statusSub,
                    accessDeniedAlert && { color: COLORS.alert, fontWeight: '800' },
                    stageLockFlash && { color: '#10B981', fontWeight: '800' },
                  ]}
                >
                  {loginFeedback}
                </Text>
                <View style={{ marginTop: 6 }}>
                  <SegmentedBar
                    progress={matchConfidence}
                    color={
                      accessDeniedAlert
                        ? COLORS.alert
                        : stageLockFlash
                        ? '#10B981'
                        : isFaceLoginStage
                        ? COLORS.accent
                        : COLORS.amber
                    }
                    label={`${Math.round(matchConfidence * 100)}%`}
                  />
                </View>
              </View>

              <View style={styles.loginActionRow}>
                <TouchableOpacity
                  activeOpacity={0.82}
                  disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                  onPress={() => verifySingleSnapshotForStage(true, null)}
                  style={[
                    styles.verifyNowBtn,
                    { flex: 1 },
                    (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                      styles.btnDisabled,
                  ]}
                >
                  <Text style={styles.verifyNowText}>
                    {!isCameraReady
                      ? 'INITIALIZING...'
                      : isCapturing
                      ? 'VERIFYING...'
                      : `[SCAN NOW] (${activeStageMeta.index}/4)`}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => {
                    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
                    onLogSecurityEvent({
                      type: 'LOGIN_QUICK_UNLOCK',
                      userName: selectedProfile.name,
                      detail: 'Instant dev Quick Unlock used from BiometricGateway',
                    });
                    const unlockCb = onAuthenticated || onLoginSuccess;
                    if (unlockCb) {
                      unlockCb(selectedProfile, 'QUICK_UNLOCK');
                    }
                  }}
                  style={styles.quickUnlockBtn}
                >
                  <Text style={styles.quickUnlockText}>[QUICK UNLOCK]</Text>
                </TouchableOpacity>
              </View>
            </TacticalBlock>
          )
        ) : (
          <TacticalBlock borderColor={COLORS.accent} padding={12}>
            <View style={styles.stepHeader}>
              <Text style={styles.blockTitle}>{currentEnrollCfg.title}</Text>
              <Text style={styles.stepCounter}>{enrollStep}/4</Text>
            </View>

            <View style={styles.stageChipRow}>
              {ENROLL_STEPS.map((st) => {
                const done = Boolean(enrollUriMap[st.step] && enrollSigMap[st.step]);
                const active = enrollStep === st.step;
                return (
                  <TouchableOpacity
                    key={st.slot}
                    activeOpacity={0.8}
                    onPress={() => setEnrollStep(st.step)}
                    style={[
                      styles.stageChip,
                      active && styles.stageChipActive,
                      done && styles.stageChipDone,
                    ]}
                  >
                    <Text
                      style={[
                        styles.stageChipText,
                        active && { color: COLORS.amber },
                        done && { color: '#10B981' },
                      ]}
                    >
                      {done ? `${st.step}:${st.tag}✓` : `${st.step}:${st.tag}`}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.stepBody}>
              {enrollStep === 1 && (
                <>
                  <TextInput
                    value={nameInput}
                    onChangeText={(txt) => {
                      setNameInput(txt);
                      if (txt.trim() && captureError === 'Please enter Operator Name first') {
                        setCaptureError(null);
                      }
                    }}
                    placeholder="Enter Operator Name"
                    placeholderTextColor={COLORS.textSecondary}
                    style={styles.textInput}
                  />

                  <View style={styles.roleRow}>
                    <Text style={styles.roleLabel}>
                      SUPER ADMIN ROLE {users.length === 0 ? '(PRIMARY)' : ''}
                    </Text>
                    <Switch
                      value={users.length === 0 ? true : isAdminRole}
                      disabled={users.length === 0}
                      onValueChange={setIsAdminRole}
                      trackColor={{ false: COLORS.border, true: COLORS.accentSoft }}
                      thumbColor={COLORS.accent}
                    />
                  </View>
                </>
              )}

              <Text style={styles.blockSub}>{currentEnrollCfg.instruction}</Text>

              {!activeStepUri ? (
                <TouchableOpacity
                  activeOpacity={0.82}
                  disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                  onPress={() =>
                    handleCaptureEnrollment(currentEnrollCfg.slot, currentEnrollCfg.tag)
                  }
                  style={[
                    enrollStep <= 2 ? styles.primaryBtn : styles.amberBtn,
                    (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                      styles.btnDisabled,
                  ]}
                >
                  <Text style={enrollStep <= 2 ? styles.primaryBtnText : styles.amberBtnText}>
                    {!isCameraReady
                      ? 'INITIALIZING MEDIAPIPE...'
                      : isCapturing
                      ? 'CAPTURING...'
                      : currentEnrollCfg.cta}
                  </Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.previewConfirmCard}>
                  <Image source={{ uri: activeStepUri }} style={styles.previewThumbLg} />
                  <View style={styles.previewMetaCol}>
                    <Text style={styles.previewTitle}>
                      {currentEnrollCfg.slot} (
                      {enrollStep <= 2
                        ? activeStepSig?.faceCenterHash || 'OK'
                        : activeStepSig?.handEdgeHash || 'OK'}
                      )
                    </Text>
                    <Text style={styles.previewSub}>
                      CON:{activeStepSig?.eyeBandContrast?.toFixed(2)} | SKIN:
                      {activeStepSig?.skinRatio?.toFixed(2)}
                    </Text>
                    <View style={styles.previewBtnRow}>
                      <TouchableOpacity
                        activeOpacity={0.82}
                        disabled={!isCameraReady || isCapturing}
                        onPress={() =>
                          handleCaptureEnrollment(currentEnrollCfg.slot, currentEnrollCfg.tag)
                        }
                        style={[styles.secondaryBtn, { flex: 0.38 }]}
                      >
                        <Text style={styles.secondaryBtnText}>[RETAKE]</Text>
                      </TouchableOpacity>

                      {enrollStep < 4 ? (
                        <TouchableOpacity
                          activeOpacity={0.82}
                          onPress={() => {
                            if (enrollStep === 1 && !nameInput.trim()) {
                              setCaptureError('Please enter Operator Name first');
                              return;
                            }
                            Haptics.selectionAsync().catch(() => {});
                            setCaptureError(null);
                            setEnrollStep(enrollStep + 1);
                          }}
                          style={[styles.primaryBtn, { flex: 0.62 }]}
                        >
                          <Text style={styles.primaryBtnText}>
                            [NEXT: STEP {enrollStep + 1}/4]
                          </Text>
                        </TouchableOpacity>
                      ) : (
                        <TouchableOpacity
                          activeOpacity={0.82}
                          disabled={isCapturing}
                          onPress={handleSaveOperatorAccount}
                          style={[styles.primaryBtn, { flex: 0.62 }]}
                        >
                          <Text style={styles.primaryBtnText}>
                            {isCapturing ? 'SAVING...' : '[SAVE OPERATOR ACCOUNT]'}
                          </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                </View>
              )}

              {enrollStep > 1 && (
                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setEnrollStep(enrollStep - 1);
                  }}
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>
                    ← BACK TO STEP {enrollStep - 1}/4
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </TacticalBlock>
        )}
      </ScrollView>
    </View>
  );
}

export default React.memo(BiometricGateway);

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingBottom: 36,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 8,
  },
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  headerGearBtn: {
    width: 28,
    height: 26,
    borderRadius: 6,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBar: {
    width: '94%',
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.block,
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  tabText: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  tabTextActive: {
    color: COLORS.accent,
  },
  visorWrap: {
    width: '94%',
    height: '32%',
    alignSelf: 'center',
    position: 'relative',
  },
  visorShadow: {
    position: 'absolute',
    top: 4,
    left: 4,
    right: -4,
    bottom: -4,
    borderRadius: 8,
    backgroundColor: COLORS.shadow,
  },
  visorShell: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.block,
    overflow: 'hidden',
    position: 'relative',
  },
  permCard: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    gap: 8,
  },
  permTitle: {
    color: COLORS.amber,
    fontSize: 11.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  permSub: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    textAlign: 'center',
    lineHeight: 14,
  },
  enableCamBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  enableCamText: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  visorOverlayTop: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  visorBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(28, 32, 41, 0.9)',
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: '78%',
  },
  visorDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  visorBadgeText: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  facingPill: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(28, 32, 41, 0.92)',
    borderWidth: 1.5,
    borderColor: COLORS.amber,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  facingText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  confidencePill: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    maxWidth: '64%',
    backgroundColor: 'rgba(19, 22, 28, 0.9)',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  confidenceText: {
    color: COLORS.accent,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  errorBanner: {
    width: '94%',
    alignSelf: 'center',
    marginTop: 8,
    backgroundColor: '#2A1417',
    borderWidth: 2,
    borderColor: COLORS.alert,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  errorTextWrap: {
    flex: 1,
    gap: 2,
  },
  errorTitle: {
    color: COLORS.alert,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  errorMsg: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  errorDismissBtn: {
    borderWidth: 1,
    borderColor: COLORS.alert,
    borderRadius: 4,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  errorDismissText: {
    color: COLORS.alert,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  panelScroll: {
    flex: 1,
    marginTop: 8,
  },
  panelContent: {
    width: '94%',
    alignSelf: 'center',
    paddingBottom: 24,
  },
  stepHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  blockTitle: {
    color: COLORS.textPrimary,
    fontSize: 11.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  stepCounter: {
    color: COLORS.amber,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  blockSub: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    lineHeight: 14,
    marginBottom: 4,
  },
  sectionLabel: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginBottom: 6,
  },
  operatorList: {
    gap: 6,
  },
  operatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blockAlt,
  },
  operatorRowActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  operatorSelectArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatarThumbSm: {
    width: 28,
    height: 28,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
  },
  avatarEmoji: {
    fontSize: 16,
  },
  profileName: {
    color: COLORS.textPrimary,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  profileRole: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
  },
  deleteOpBtn: {
    borderWidth: 1.5,
    borderColor: COLORS.alert,
    backgroundColor: '#251619',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  deleteOpText: {
    color: COLORS.alert,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  stageChipRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 8,
    marginBottom: 4,
  },
  stageChip: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blockAlt,
    alignItems: 'center',
  },
  stageChipActive: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  stageChipDone: {
    borderColor: '#10B981',
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
  },
  stageChipText: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  statusBox: {
    marginTop: 6,
    backgroundColor: COLORS.blockAlt,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    padding: 9,
  },
  statusMain: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  statusSub: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    marginTop: 3,
  },
  loginActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  verifyNowBtn: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 11,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  quickUnlockBtn: {
    backgroundColor: COLORS.amberSoft,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingVertical: 11,
    paddingHorizontal: 11,
    alignItems: 'center',
  },
  quickUnlockText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  verifyNowText: {
    color: COLORS.accent,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  stepBody: {
    gap: 8,
    marginTop: 4,
  },
  textInput: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    color: COLORS.textPrimary,
    fontFamily: 'monospace',
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  roleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  roleLabel: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  previewConfirmCard: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    padding: 9,
    alignItems: 'center',
  },
  previewThumbLg: {
    width: 68,
    height: 82,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
  },
  previewMetaCol: {
    flex: 1,
    gap: 5,
  },
  previewTitle: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  previewSub: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    lineHeight: 13,
  },
  previewBtnRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 2,
  },
  amberBtn: {
    backgroundColor: COLORS.amberSoft,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
  },
  amberBtnText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  primaryBtn: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: COLORS.accent,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  secondaryBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  btnDisabled: {
    opacity: 0.45,
  },
});
