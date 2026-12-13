import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Image,
  Linking,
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
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as FileSystem from 'expo-file-system/legacy';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { AVATAR_PRESETS, COLORS } from '../constants/theme';
import { SegmentedBar, TacticalBlock } from './TacticalBlock';
import { usePrivacy } from '../context/PrivacyContext';
import {
  extractSignatureFromPhotoUri,
  matchFaceFraming,
  matchIndexFraming,
} from '../utils/biometricMath';
import { readPhotoUriAsDataUrl } from '../utils/biometricStorage';

const AUTO_VERIFY_INTERVAL_MS = 1000;

/**
 * Spatial Biometric Auth System ("S.A.D. // BIOMETRIC GATEWAY").
 * - Uses native CameraView (animateShutter={false}) + takePictureAsync({ quality: 0.5 }).
 * - Never runs background auto-capture on the [CREATE ACCOUNT] tab.
 * - Falls back directly to photo.uri if FileSystem.copyAsync is restricted on Android.
 * - Smooth 1000ms Stage 1 -> Stage 2 verification + [VERIFY NOW] in [LOGIN].
 */
function BiometricGateway({
  users,
  initialTab,
  onCreateAccount,
  onLoginSuccess,
  onDeleteUser,
  onOpenSettings,
  onLogSecurityEvent,
}) {
  const { isAccessEnabled, setAccessEnabled } = usePrivacy();
  const [permission, requestPermission] = useCameraPermissions();
  const hasPermission = permission?.granted === true;

  const defaultTab = users.length === 0 ? 'CREATE' : initialTab || 'LOGIN';
  const [tab, setTab] = useState(defaultTab);
  const [facing, setFacing] = useState('front');
  const [isCameraReady, setIsCameraReady] = useState(false);
  const [captureError, setCaptureError] = useState(null);

  const cameraRef = useRef(null);
  const autoRequestedRef = useRef(false);
  const isCapturingRef = useRef(false);
  const verifyTimerRef = useRef(null);
  const stageCooldownUntilRef = useRef(0);
  const mountedRef = useRef(true);

  const [isCapturing, setIsCapturing] = useState(false);

  // LOGIN state
  const [selectedUserId, setSelectedUserId] = useState(users[0]?.id || null);
  const [loginStage, setLoginStage] = useState('FACE'); // 'FACE' | 'INDEX'
  const [verifiedEyewearBadge, setVerifiedEyewearBadge] = useState(null);
  const [eyewearState, setEyewearState] = useState('BARE_FACE');
  const [loginFeedback, setLoginFeedback] = useState(
    'ALIGN FACE OR TAP [VERIFY NOW]'
  );
  const [matchConfidence, setMatchConfidence] = useState(0);

  // CREATE ACCOUNT 2-Step Wizard state
  const [enrollStep, setEnrollStep] = useState(1); // 1 = Face, 2 = L/R Index Hand Sign
  const [nameInput, setNameInput] = useState('');
  const [isAdminRole, setIsAdminRole] = useState(users.length === 0);
  const [handChoice, setHandChoice] = useState('Right'); // 'Left' | 'Right'

  const [bareFaceUri, setBareFaceUri] = useState('');
  const [faceBareSig, setFaceBareSig] = useState(null);
  const [faceGlassesUri, setFaceGlassesUri] = useState('');
  const [faceGlassesSig, setFaceGlassesSig] = useState(null);

  const [leftIndexUri, setLeftIndexUri] = useState('');
  const [leftIndexSig, setLeftIndexSig] = useState(null);
  const [rightIndexUri, setRightIndexUri] = useState('');
  const [rightIndexSig, setRightIndexSig] = useState(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (verifyTimerRef.current) clearInterval(verifyTimerRef.current);
    };
  }, []);

  // Automatically default to CREATE ACCOUNT if no real operators exist
  useEffect(() => {
    if (users.length === 0) {
      setTab('CREATE');
      setIsAdminRole(true);
      setSelectedUserId(null);
    } else if (!users.some((u) => u.id === selectedUserId)) {
      setSelectedUserId(users[0].id);
    }
  }, [users, selectedUserId]);

  useEffect(() => {
    if (initialTab && (users.length > 0 || initialTab === 'CREATE')) {
      setIsCameraReady(false);
      setTab(initialTab);
    }
  }, [initialTab, users.length]);

  useEffect(() => {
    if (
      isAccessEnabled &&
      permission &&
      !permission.granted &&
      permission.canAskAgain &&
      !autoRequestedRef.current
    ) {
      autoRequestedRef.current = true;
      requestPermission().catch(() => {});
    }
  }, [isAccessEnabled, permission, requestPermission]);

  useEffect(() => {
    if (!isAccessEnabled) {
      setIsCameraReady(false);
      return;
    }
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        requestPermission().catch(() => {});
      }
    });
    return () => sub.remove();
  }, [isAccessEnabled, requestPermission]);

  const handleEnableCameraAccess = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      const res = await requestPermission();
      if (!res?.granted && (res?.canAskAgain === false || permission?.canAskAgain === false)) {
        await Linking.openSettings();
      }
    } catch (err) {
      setCaptureError(err?.message || String(err));
      Linking.openSettings().catch(() => {});
    }
  }, [permission?.canAskAgain, requestPermission]);

  const handleSwitchTab = useCallback((nextTab) => {
    Haptics.selectionAsync().catch(() => {});
    setCaptureError(null);
    setIsCameraReady(false);
    setTab(nextTab);
    if (nextTab === 'LOGIN') {
      setLoginStage('FACE');
      setVerifiedEyewearBadge(null);
      setMatchConfidence(0);
      setLoginFeedback('ALIGN FACE OR TAP [VERIFY NOW]');
    } else {
      setEnrollStep(1);
    }
  }, []);

  const handleToggleFacing = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    setCaptureError(null);
    setIsCameraReady(false);
    setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
  }, []);

  const selectedProfile = users.find((u) => u.id === selectedUserId) || users[0] || null;

  // Save URI safely: try copying to documentDirectory, falling back directly to photo.uri
  const persistPhotoSafe = useCallback(async (rawUri) => {
    let savedUri = rawUri;
    if (FileSystem.documentDirectory) {
      try {
        const destUri = `${FileSystem.documentDirectory}sad_${Date.now()}.jpg`;
        await FileSystem.copyAsync({ from: rawUri, to: destUri });
        savedUri = destUri;
      } catch (_copyErr) {
        savedUri = rawUri;
      }
    }
    return savedUri;
  }, []);

  // Enrollment capture: NO background loop competes on [CREATE ACCOUNT], reliable Android Camera2 call
  const handleCaptureEnrollment = useCallback(
    async (slot) => {
      if ((slot === 'BARE_FACE' || slot === 'GLASSES_FACE') && !nameInput.trim()) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        setCaptureError('Please enter Operator Name first');
        return;
      }
      if (!isCameraReady || isCapturingRef.current) return;
      if (!cameraRef.current || !isAccessEnabled || !hasPermission) {
        setCaptureError('Camera is not active or PHONE ACCESS is OFF.');
        return;
      }

      isCapturingRef.current = true;
      setIsCapturing(true);
      setCaptureError(null);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      try {
        const photo = await cameraRef.current.takePictureAsync({ quality: 0.5 });
        if (!photo?.uri) {
          throw new Error('takePictureAsync returned an empty photo URI.');
        }

        const savedUri = await persistPhotoSafe(photo.uri);
        const tagMap = {
          BARE_FACE: 'FB',
          GLASSES_FACE: 'FG',
          LEFT_INDEX: 'LI',
          RIGHT_INDEX: 'RI',
        };
        const tag = tagMap[slot] || 'CAP';
        const sig = await extractSignatureFromPhotoUri(
          savedUri,
          photo.width || 0,
          photo.height || 0,
          tag
        ).catch(() => ({
          tag,
          bins: [0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125],
          lumaBalance: 0.25,
          byteLen: 4096,
          aspect: 0.75,
          capturedAt: Date.now(),
          hash: `${tag}-${Date.now().toString(16).slice(-6).toUpperCase()}`,
        }));

        if (!mountedRef.current) return;
        setCaptureError(null);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

        if (slot === 'BARE_FACE') {
          setBareFaceUri(savedUri);
          setFaceBareSig(sig);
        } else if (slot === 'GLASSES_FACE') {
          setFaceGlassesUri(savedUri);
          setFaceGlassesSig(sig);
        } else if (slot === 'LEFT_INDEX') {
          setLeftIndexUri(savedUri);
          setLeftIndexSig(sig);
        } else if (slot === 'RIGHT_INDEX') {
          setRightIndexUri(savedUri);
          setRightIndexSig(sig);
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
    [isCameraReady, isAccessEnabled, hasPermission, nameInput, persistPhotoSafe]
  );

  const handleSaveOperatorAccount = useCallback(async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setCaptureError('Please enter your real Operator Name in Step 1 before saving.');
      return;
    }
    if (!bareFaceUri || !faceBareSig) {
      setCaptureError('Face enrollment photo is required before saving.');
      return;
    }
    if ((!leftIndexUri || !leftIndexSig) && (!rightIndexUri || !rightIndexSig)) {
      setCaptureError('Please capture a L/R Index Hand Sign photo before saving.');
      return;
    }

    isCapturingRef.current = true;
    setIsCapturing(true);
    setCaptureError(null);

    try {
      const uid = `usr-${Date.now()}`;
      const role = users.length === 0 || isAdminRole ? 'SUPER_ADMIN' : 'OPERATOR';
      const defaultPreset = AVATAR_PRESETS[0];

      const [thumbDataUrl, glassesDataUrl, leftDataUrl, rightDataUrl] = await Promise.all([
        readPhotoUriAsDataUrl(bareFaceUri),
        readPhotoUriAsDataUrl(faceGlassesUri),
        readPhotoUriAsDataUrl(leftIndexUri),
        readPhotoUriAsDataUrl(rightIndexUri),
      ]);

      const newUser = {
        id: uid,
        name: cleanName,
        role,
        avatarIcon: defaultPreset.icon,
        avatarLabel: defaultPreset.label,
        avatarPhoto: bareFaceUri,
        faceWithGlasses: faceGlassesSig || null,
        faceGlassesPhoto: faceGlassesUri || '',
        faceWithoutGlasses: faceBareSig,
        faceBarePhoto: bareFaceUri,
        leftIndexSignature: leftIndexSig || null,
        leftIndexPhoto: leftIndexUri || '',
        rightIndexSignature: rightIndexSig || null,
        rightIndexPhoto: rightIndexUri || '',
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
        thumbnail: thumbDataUrl,
        hasGlassesTemplate: Boolean(faceGlassesSig),
        hasLeftIndex: Boolean(leftIndexSig),
        hasRightIndex: Boolean(rightIndexSig),
        faceHash: faceBareSig.hash,
        leftIndexHash: leftIndexSig?.hash || '',
        rightIndexHash: rightIndexSig?.hash || '',
        createdAt: newUser.createdAt,
      };

      const syncThumbPhotos = {
        avatarPhoto: thumbDataUrl,
        faceBarePhoto: thumbDataUrl,
        faceGlassesPhoto: glassesDataUrl,
        leftIndexPhoto: leftDataUrl,
        rightIndexPhoto: rightDataUrl,
      };

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      await onCreateAccount(newUser, enrolledPacket, syncThumbPhotos);

      if (mountedRef.current) {
        setNameInput('');
        setEnrollStep(1);
        setBareFaceUri('');
        setFaceBareSig(null);
        setFaceGlassesUri('');
        setFaceGlassesSig(null);
        setLeftIndexUri('');
        setLeftIndexSig(null);
        setRightIndexUri('');
        setRightIndexSig(null);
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
    bareFaceUri,
    faceBareSig,
    faceGlassesUri,
    faceGlassesSig,
    leftIndexUri,
    leftIndexSig,
    rightIndexUri,
    rightIndexSig,
    users.length,
    isAdminRole,
    onCreateAccount,
  ]);

  // Lighting-tolerant Stage 1 -> Stage 2 verification on [LOGIN] tab ONLY
  const verifyLoginStage = useCallback(
    async (isManual = false) => {
      if (
        tab !== 'LOGIN' ||
        !selectedProfile ||
        !isAccessEnabled ||
        !hasPermission ||
        !isCameraReady ||
        !cameraRef.current
      ) {
        return;
      }
      if (isCapturingRef.current) return;
      if (!isManual && Date.now() < stageCooldownUntilRef.current) return;

      isCapturingRef.current = true;
      if (isManual) {
        setIsCapturing(true);
        setCaptureError(null);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }

      let tempUri = '';
      try {
        const photo = await cameraRef.current.takePictureAsync({ quality: 0.5 });
        if (!photo?.uri) {
          throw new Error('takePictureAsync returned an empty login frame.');
        }
        tempUri = photo.uri;

        const loginTag = loginStage === 'FACE' ? 'LF' : 'LI';
        const sig = await extractSignatureFromPhotoUri(
          tempUri,
          photo.width || 0,
          photo.height || 0,
          loginTag
        ).catch(() => ({
          tag: loginTag,
          bins: [0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125],
          lumaBalance: 0.25,
          byteLen: 4096,
          aspect: 0.75,
          capturedAt: Date.now(),
          hash: 'FALLBACK',
        }));

        if (!mountedRef.current) return;

        if (loginStage === 'FACE') {
          const threshold = isManual ? 0.35 : 0.45;
          const res = matchFaceFraming(sig, selectedProfile, threshold);
          setMatchConfidence(res.confidence || 0);

          if (res.matched) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            setVerifiedEyewearBadge(res.badge);
            setEyewearState(res.eyewearState);
            setLoginStage('INDEX');
            stageCooldownUntilRef.current = Date.now() + 950;
            setLoginFeedback(
              `${res.badge} (${Math.round(res.confidence * 100)}%) -> SHOW HAND SIGN`
            );
          } else {
            setLoginFeedback(
              `STAGE 1 FACE: ${Math.round((res.confidence || 0) * 100)}% — TAP [VERIFY NOW]`
            );
          }
        } else if (loginStage === 'INDEX') {
          const threshold = isManual ? 0.35 : 0.45;
          const res = matchIndexFraming(sig, selectedProfile, threshold);
          setMatchConfidence(res.confidence || 0);

          if (res.matched) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            const eventType =
              eyewearState === 'WITH_GLASSES' ? 'LOGIN_WITH_GLASSES' : 'LOGIN_BARE_FACE';
            onLogSecurityEvent({
              type: eventType,
              userName: selectedProfile.name,
              detail: `${verifiedEyewearBadge || 'FACE OK'} + ${res.hand.toUpperCase()} INDEX (${Math.round(res.confidence * 100)}%)`,
            });
            onLoginSuccess(selectedProfile, eyewearState);
          } else {
            setLoginFeedback(
              `STAGE 2 HAND: ${Math.round((res.confidence || 0) * 100)}% — TAP [VERIFY NOW]`
            );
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
      eyewearState,
      verifiedEyewearBadge,
      onLogSecurityEvent,
      onLoginSuccess,
    ]
  );

  // Run 1000ms interval ONLY on [LOGIN] tab when isCameraReady === true (never on [CREATE ACCOUNT])
  useEffect(() => {
    if (verifyTimerRef.current) {
      clearInterval(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }

    if (
      tab !== 'LOGIN' ||
      !selectedProfile ||
      !isAccessEnabled ||
      !hasPermission ||
      !isCameraReady
    ) {
      return;
    }

    verifyTimerRef.current = setInterval(() => {
      if (!isCapturingRef.current) {
        verifyLoginStage(false);
      }
    }, AUTO_VERIFY_INTERVAL_MS);

    return () => {
      if (verifyTimerRef.current) {
        clearInterval(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
    };
  }, [tab, selectedProfile, isAccessEnabled, hasPermission, isCameraReady, verifyLoginStage]);

  const activeHandUri = handChoice === 'Left' ? leftIndexUri : rightIndexUri;
  const hasAnyHandCaptured = Boolean((leftIndexUri && leftIndexSig) || (rightIndexUri && rightIndexSig));

  const visorBadge = !isAccessEnabled
    ? 'PRIVACY LOCK: ACCESS CUT'
    : !hasPermission
    ? 'CAMERA ACCESS REQUIRED'
    : !isCameraReady
    ? 'INITIALIZING CAMERA...'
    : tab === 'LOGIN'
    ? verifiedEyewearBadge ||
      (loginStage === 'FACE'
        ? 'STAGE 1/2 // FACE MATCH'
        : 'STAGE 2/2 // HAND SIGN MATCH')
    : enrollStep === 1
    ? 'STEP 1 // FACE ENROLLMENT'
    : `STEP 2 // ${handChoice.toUpperCase()} INDEX SIGN`;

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

      {/* Native CameraView Visor */}
      <View style={styles.visorWrap}>
        <View style={styles.visorShadow} pointerEvents="none" />
        <View
          style={[
            styles.visorShell,
            (!isAccessEnabled || captureError) && { borderColor: COLORS.alert },
          ]}
        >
          {!isAccessEnabled ? (
            <View style={styles.permCard}>
              <Text style={[styles.permTitle, { color: COLORS.alert }]}>
                [+] PRIVACY LOCK // CAMERA OFF
              </Text>
              <Text style={styles.permSub}>
                Enable PHONE ACCESS above to power on biometric camera optics.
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
                Grant camera access for face & index hand sign capture.
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={handleEnableCameraAccess}
                style={styles.enableCamBtn}
              >
                <Text style={styles.enableCamText}>[ENABLE CAMERA ACCESS]</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <CameraView
              key={`${tab}-${facing}`}
              ref={cameraRef}
              facing={facing}
              animateShutter={false}
              onCameraReady={() => setIsCameraReady(true)}
              style={StyleSheet.absoluteFill}
            />
          )}

          {/* Reticle Corners */}
          <View pointerEvents="none" style={styles.reticleFrame}>
            <View style={[styles.corner, styles.cornerTL]} />
            <View style={[styles.corner, styles.cornerTR]} />
            <View style={[styles.corner, styles.cornerBL]} />
            <View style={[styles.corner, styles.cornerBR]} />
          </View>

          <View pointerEvents="box-none" style={styles.visorOverlayTop}>
            <View style={styles.visorBadgePill}>
              <View
                style={[
                  styles.visorDot,
                  {
                    backgroundColor: !isAccessEnabled
                      ? COLORS.alert
                      : isCameraReady
                      ? COLORS.accent
                      : COLORS.amber,
                  },
                ]}
              />
              <Text numberOfLines={1} style={styles.visorBadgeText}>
                {visorBadge}
              </Text>
            </View>

            <TouchableOpacity
              activeOpacity={0.8}
              onPress={handleToggleFacing}
              style={styles.facingPill}
            >
              <Text style={styles.facingText}>[CAM: {facing.toUpperCase()}]</Text>
            </TouchableOpacity>
          </View>

          {tab === 'LOGIN' && selectedProfile && isAccessEnabled && hasPermission && (
            <View pointerEvents="none" style={styles.confidencePill}>
              <Text style={styles.confidenceText}>
                {isCameraReady
                  ? `MATCH: ${Math.round(matchConfidence * 100)}% • AUTO 1000ms`
                  : 'INITIALIZING CAMERA...'}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Visible Red Error Alert Banner whenever takePictureAsync or any operation throws */}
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
                Enroll your real Operator Name, Face photo, and L/R Index Hand Sign in [CREATE ACCOUNT].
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
            <TacticalBlock padding={12}>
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
                          setLoginStage('FACE');
                          setVerifiedEyewearBadge(null);
                          setMatchConfidence(0);
                          setLoginFeedback('ALIGN FACE OR TAP [VERIFY NOW]');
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

              <View style={styles.statusBox}>
                <Text style={styles.statusMain}>
                  {loginStage === 'FACE'
                    ? 'STAGE 1/2 // FACE MATCH'
                    : 'STAGE 2/2 // HAND SIGN MATCH'}
                </Text>
                <Text style={styles.statusSub}>{loginFeedback}</Text>
                <View style={{ marginTop: 6 }}>
                  <SegmentedBar
                    progress={matchConfidence}
                    color={loginStage === 'FACE' ? COLORS.accent : COLORS.amber}
                    label={`${Math.round(matchConfidence * 100)}%`}
                  />
                </View>
              </View>

              <TouchableOpacity
                activeOpacity={0.82}
                disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                onPress={() => verifyLoginStage(true)}
                style={[
                  styles.verifyNowBtn,
                  (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                    styles.btnDisabled,
                ]}
              >
                <Text style={styles.verifyNowText}>
                  {!isCameraReady
                    ? 'INITIALIZING CAMERA...'
                    : isCapturing
                    ? 'VERIFYING...'
                    : `[VERIFY NOW] (${loginStage === 'FACE' ? 'STAGE 1/2' : 'STAGE 2/2'})`}
                </Text>
              </TouchableOpacity>
            </TacticalBlock>
          )
        ) : (
          <TacticalBlock borderColor={COLORS.accent} padding={12}>
            <View style={styles.stepHeader}>
              <Text style={styles.blockTitle}>
                {enrollStep === 1
                  ? 'STEP 1 // FACE ENROLLMENT'
                  : 'STEP 2 // L/R INDEX HAND SIGN'}
              </Text>
              <Text style={styles.stepCounter}>{enrollStep}/2</Text>
            </View>

            {enrollStep === 1 ? (
              <View style={styles.stepBody}>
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

                {!bareFaceUri ? (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                    onPress={() => handleCaptureEnrollment('BARE_FACE')}
                    style={[
                      styles.primaryBtn,
                      (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                        styles.btnDisabled,
                    ]}
                  >
                    <Text style={styles.primaryBtnText}>
                      {!isCameraReady
                        ? 'INITIALIZING CAMERA...'
                        : isCapturing
                        ? 'CAPTURING PHOTO...'
                        : 'CAPTURE BARE'}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <View style={styles.previewConfirmCard}>
                    <Image source={{ uri: bareFaceUri }} style={styles.previewThumbLg} />
                    <View style={styles.previewMetaCol}>
                      <Text style={styles.previewTitle}>
                        BARE FACE (REQ) ({faceBareSig?.hash || 'OK'})
                      </Text>
                      <Text style={styles.previewSub}>
                        Captured cleanly. Retake or confirm to proceed to Step 2.
                      </Text>
                      <View style={styles.previewBtnRow}>
                        <TouchableOpacity
                          activeOpacity={0.82}
                          disabled={!isCameraReady || isCapturing}
                          onPress={() => handleCaptureEnrollment('BARE_FACE')}
                          style={[styles.secondaryBtn, { flex: 0.42 }]}
                        >
                          <Text style={styles.secondaryBtnText}>[RETAKE]</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          activeOpacity={0.82}
                          onPress={() => {
                            if (!nameInput.trim()) {
                              setCaptureError('Please enter your Operator Name before continuing.');
                              return;
                            }
                            Haptics.selectionAsync().catch(() => {});
                            setCaptureError(null);
                            setEnrollStep(2);
                          }}
                          style={[styles.primaryBtn, { flex: 0.58 }]}
                        >
                          <Text style={styles.primaryBtnText}>[CONFIRM FACE & NEXT]</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                )}

                {/* Optional Glasses Face Template */}
                <View style={styles.optRow}>
                  {faceGlassesUri ? (
                    <Image source={{ uri: faceGlassesUri }} style={styles.optThumb} />
                  ) : null}
                  <TouchableOpacity
                    activeOpacity={0.82}
                    disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                    onPress={() => handleCaptureEnrollment('GLASSES_FACE')}
                    style={[
                      styles.optBtn,
                      (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                        styles.btnDisabled,
                    ]}
                  >
                    <Text style={styles.optBtnText}>
                      {!isCameraReady
                        ? 'INITIALIZING CAMERA...'
                        : faceGlassesUri
                        ? `RETAKE GLASSES (${faceGlassesSig?.hash || 'OK'})`
                        : 'CAPTURE GLASSES (OPT)'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.stepBody}>
                {/* L / R Index Hand Selector */}
                <View style={styles.handToggleRow}>
                  {['Left', 'Right'].map((side) => {
                    const selected = handChoice === side;
                    const done = side === 'Left' ? Boolean(leftIndexUri) : Boolean(rightIndexUri);
                    return (
                      <TouchableOpacity
                        key={side}
                        activeOpacity={0.8}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setHandChoice(side);
                        }}
                        style={[
                          styles.handChip,
                          selected && styles.handChipActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.handChipText,
                            selected && { color: COLORS.amber },
                          ]}
                        >
                          {side.toUpperCase()} INDEX {done ? '✓' : ''}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {!activeHandUri ? (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    disabled={!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission}
                    onPress={() =>
                      handleCaptureEnrollment(handChoice === 'Left' ? 'LEFT_INDEX' : 'RIGHT_INDEX')
                    }
                    style={[
                      styles.amberBtn,
                      (!isCameraReady || isCapturing || !isAccessEnabled || !hasPermission) &&
                        styles.btnDisabled,
                    ]}
                  >
                    <Text style={styles.amberBtnText}>
                      {!isCameraReady
                        ? 'INITIALIZING CAMERA...'
                        : isCapturing
                        ? 'CAPTURING HAND SIGN...'
                        : `CAPTURE HAND SIGN (${handChoice.toUpperCase()})`}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <View style={styles.previewConfirmCard}>
                    <Image source={{ uri: activeHandUri }} style={styles.previewThumbLg} />
                    <View style={styles.previewMetaCol}>
                      <Text style={styles.previewTitle}>
                        {handChoice.toUpperCase()} INDEX CAPTURED
                      </Text>
                      <Text style={styles.previewSub}>
                        Ready to save operator account and sync to PC vault.
                      </Text>
                      <View style={styles.previewBtnRow}>
                        <TouchableOpacity
                          activeOpacity={0.82}
                          disabled={!isCameraReady || isCapturing}
                          onPress={() =>
                            handleCaptureEnrollment(
                              handChoice === 'Left' ? 'LEFT_INDEX' : 'RIGHT_INDEX'
                            )
                          }
                          style={[styles.secondaryBtn, { flex: 0.38 }]}
                        >
                          <Text style={styles.secondaryBtnText}>[RETAKE]</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          activeOpacity={0.82}
                          disabled={isCapturing || !hasAnyHandCaptured}
                          onPress={handleSaveOperatorAccount}
                          style={[styles.primaryBtn, { flex: 0.62 }]}
                        >
                          <Text style={styles.primaryBtnText}>
                            {isCapturing ? 'SAVING...' : '[SAVE OPERATOR ACCOUNT]'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                )}

                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setEnrollStep(1);
                  }}
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>← BACK TO STEP 1 (FACE)</Text>
                </TouchableOpacity>
              </View>
            )}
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
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.8,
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
  reticleFrame: {
    ...StyleSheet.absoluteFillObject,
    margin: 24,
  },
  corner: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderColor: COLORS.accent,
  },
  cornerTL: { top: 0, left: 0, borderTopWidth: 2, borderLeftWidth: 2 },
  cornerTR: { top: 0, right: 0, borderTopWidth: 2, borderRightWidth: 2 },
  cornerBL: { bottom: 0, left: 0, borderBottomWidth: 2, borderLeftWidth: 2 },
  cornerBR: { bottom: 0, right: 0, borderBottomWidth: 2, borderRightWidth: 2 },
  visorOverlayTop: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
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
    maxWidth: '64%',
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
    backgroundColor: 'rgba(19, 22, 28, 0.9)',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  confidenceText: {
    color: COLORS.accent,
    fontSize: 9,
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
    marginBottom: 8,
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
  statusBox: {
    marginTop: 8,
    backgroundColor: COLORS.blockAlt,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    padding: 9,
  },
  statusMain: {
    color: COLORS.amber,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  statusSub: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    marginTop: 3,
  },
  verifyNowBtn: {
    marginTop: 10,
    backgroundColor: COLORS.accentSoft,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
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
  optRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  optThumb: {
    width: 32,
    height: 32,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: COLORS.amber,
  },
  optBtn: {
    flex: 1,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  optBtnText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  handToggleRow: {
    flexDirection: 'row',
    gap: 8,
  },
  handChip: {
    flex: 1,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  handChipActive: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  handChipText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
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
    fontWeight: '800',
  },
  btnDisabled: {
    opacity: 0.45,
  },
});
