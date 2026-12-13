import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Image,
  InteractionManager,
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
import * as Haptics from 'expo-haptics';
import { AVATAR_PRESETS, COLORS } from '../constants/theme';
import PrivacyControlCard from './PrivacyControlCard';
import { SegmentedBar, TacticalBlock } from './TacticalBlock';
import { usePrivacy } from '../context/PrivacyContext';
import {
  extractCameraFramingSignature,
  matchFaceFraming,
  matchIndexFraming,
} from '../utils/biometricMath';
import { saveBiometricPhotoFile } from '../utils/biometricStorage';

const AUTO_SCAN_INTERVAL_MS = 600;

/**
 * Real Dual-State Spatial Biometric Auth System ("S.A.D. // BIOMETRIC GATEWAY").
 * - Zero demo/bypass buttons or pre-seeded dummy users.
 * - Uses lightweight native CameraView (animateShutter={false}) + 600ms throttled scan + InteractionManager.
 * - Persists real JPEG photos into FileSystem.documentDirectory and profiles into AsyncStorage (@sad_real_operators).
 */
function BiometricGateway({
  users,
  initialTab,
  onCreateAccount,
  onLoginSuccess,
  onLogSecurityEvent,
}) {
  const { isAccessEnabled, setAccessEnabled } = usePrivacy();
  const [permission, requestPermission] = useCameraPermissions();
  const hasPermission = permission?.granted === true;

  const defaultTab = users.length === 0 ? 'CREATE' : initialTab || 'LOGIN';
  const [tab, setTab] = useState(defaultTab);
  const [facing, setFacing] = useState('front');
  const [cameraReady, setCameraReady] = useState(false);

  const camRef = useRef(null);
  const autoRequestedRef = useRef(false);
  const scanInFlightRef = useRef(false);
  const scanTimerRef = useRef(null);
  const stageCooldownUntilRef = useRef(0);
  const mountedRef = useRef(true);

  // LOGIN state
  const [selectedUserId, setSelectedUserId] = useState(users[0]?.id || null);
  const [loginStage, setLoginStage] = useState('FACE'); // 'FACE' | 'INDEX'
  const [verifiedEyewearBadge, setVerifiedEyewearBadge] = useState(null);
  const [eyewearState, setEyewearState] = useState('BARE_FACE');
  const [loginFeedback, setLoginFeedback] = useState(
    'ALIGN REAL FACE INSIDE VISOR OR TAP [CAPTURE & VERIFY NOW]'
  );
  const [matchConfidence, setMatchConfidence] = useState(0);
  const [isVerifyingManual, setIsVerifyingManual] = useState(false);

  // CREATE ACCOUNT 2-Step real capture state
  const [enrollStep, setEnrollStep] = useState(1); // 1 = Identity + Face Enrollment, 2 = L/R Index Hand Sign
  const [nameInput, setNameInput] = useState('');
  const [isAdminRole, setIsAdminRole] = useState(users.length === 0);
  const [selectedAvatar, setSelectedAvatar] = useState(AVATAR_PRESETS[0]);
  const [enrollStatus, setEnrollStatus] = useState('CAPTURE BARE FACE (REQUIRED) TO CONTINUE');
  const [isCapturing, setIsCapturing] = useState(false);

  const [faceBareSig, setFaceBareSig] = useState(null);
  const [faceBarePreview, setFaceBarePreview] = useState('');
  const [faceBareBase64, setFaceBareBase64] = useState('');

  const [faceGlassesSig, setFaceGlassesSig] = useState(null);
  const [faceGlassesPreview, setFaceGlassesPreview] = useState('');
  const [faceGlassesBase64, setFaceGlassesBase64] = useState('');

  const [leftIndexSig, setLeftIndexSig] = useState(null);
  const [leftIndexPreview, setLeftIndexPreview] = useState('');
  const [leftIndexBase64, setLeftIndexBase64] = useState('');

  const [rightIndexSig, setRightIndexSig] = useState(null);
  const [rightIndexPreview, setRightIndexPreview] = useState('');
  const [rightIndexBase64, setRightIndexBase64] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    };
  }, []);

  // Auto-switch to CREATE ACCOUNT when zero real operators exist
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
      setCameraReady(false);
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
    } catch (_e) {
      Linking.openSettings().catch(() => {});
    }
  }, [permission?.canAskAgain, requestPermission]);

  const handleToggleFacing = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    setCameraReady(false);
    setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
  }, []);

  const selectedProfile = users.find((u) => u.id === selectedUserId) || users[0] || null;

  const captureCameraSample = useCallback(async (tag) => {
    if (!camRef.current || !isAccessEnabled || !hasPermission || !cameraReady) {
      return null;
    }
    try {
      const pic = await camRef.current.takePictureAsync({
        base64: true,
        quality: 0.22,
        shutterSound: false,
        skipProcessing: true,
      });
      if (!pic?.base64) return null;

      return await new Promise((resolve) => {
        InteractionManager.runAfterInteractions(() => {
          const sig = extractCameraFramingSignature(
            pic.base64,
            pic.width || 0,
            pic.height || 0,
            tag
          );
          if (!sig) {
            resolve(null);
            return;
          }
          resolve({
            sig,
            dataUrl: `data:image/jpeg;base64,${pic.base64}`,
            base64: pic.base64,
          });
        });
      });
    } catch (_e) {
      return null;
    }
  }, [isAccessEnabled, hasPermission, cameraReady]);

  // Real biometric enrollment capture handlers
  const handleCaptureEnrollmentSlot = useCallback(
    async (slot) => {
      if (isCapturing) return;
      if (!isAccessEnabled || !hasPermission || !cameraReady) {
        setEnrollStatus('ENABLE PHONE ACCESS & CAMERA TO CAPTURE');
        return;
      }
      setIsCapturing(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setEnrollStatus(`CAPTURING ${slot.replace('_', ' ')}...`);

      try {
        const tagMap = {
          BARE_FACE: 'FB',
          GLASSES_FACE: 'FG',
          LEFT_INDEX: 'LI',
          RIGHT_INDEX: 'RI',
        };
        const sample = await captureCameraSample(tagMap[slot] || 'CAP');
        if (!mountedRef.current) return;

        if (!sample) {
          setEnrollStatus('CAPTURE FAILED — HOLD STEADY IN GOOD LIGHT');
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
          return;
        }

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        if (slot === 'BARE_FACE') {
          setFaceBareSig(sample.sig);
          setFaceBarePreview(sample.dataUrl);
          setFaceBareBase64(sample.base64);
          setEnrollStatus(`BARE FACE LOCKED (${sample.sig.hash})`);
        } else if (slot === 'GLASSES_FACE') {
          setFaceGlassesSig(sample.sig);
          setFaceGlassesPreview(sample.dataUrl);
          setFaceGlassesBase64(sample.base64);
          setEnrollStatus(`GLASSES FACE LOCKED (${sample.sig.hash})`);
        } else if (slot === 'LEFT_INDEX') {
          setLeftIndexSig(sample.sig);
          setLeftIndexPreview(sample.dataUrl);
          setLeftIndexBase64(sample.base64);
          setEnrollStatus(`LEFT INDEX HAND SIGN LOCKED (${sample.sig.hash})`);
        } else if (slot === 'RIGHT_INDEX') {
          setRightIndexSig(sample.sig);
          setRightIndexPreview(sample.dataUrl);
          setRightIndexBase64(sample.base64);
          setEnrollStatus(`RIGHT INDEX HAND SIGN LOCKED (${sample.sig.hash})`);
        }
      } finally {
        if (mountedRef.current) setIsCapturing(false);
      }
    },
    [isCapturing, isAccessEnabled, hasPermission, cameraReady, captureCameraSample]
  );

  const handleCompleteEnrollment = useCallback(async () => {
    const cleanName = nameInput.trim();
    if (!cleanName) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
      setEnrollStatus('ENTER REAL OPERATOR NAME FIRST');
      return;
    }
    if (!faceBareSig || !faceBareBase64) {
      setEnrollStatus('BARE FACE CAPTURE IS REQUIRED');
      return;
    }
    if (!leftIndexSig && !rightIndexSig) {
      setEnrollStatus('CAPTURE AT LEAST ONE L/R INDEX HAND SIGN');
      return;
    }

    setIsCapturing(true);
    setEnrollStatus('SAVING BIOMETRIC VAULT TO DEVICE...');

    try {
      const uid = `usr-${Date.now()}`;
      const role = users.length === 0 || isAdminRole ? 'SUPER_ADMIN' : 'OPERATOR';

      const [faceBareUri, faceGlassesUri, leftIndexUri, rightIndexUri] = await Promise.all([
        saveBiometricPhotoFile(uid, 'face_bare', faceBareBase64),
        faceGlassesBase64
          ? saveBiometricPhotoFile(uid, 'face_glasses', faceGlassesBase64)
          : Promise.resolve(''),
        leftIndexBase64
          ? saveBiometricPhotoFile(uid, 'left_index', leftIndexBase64)
          : Promise.resolve(''),
        rightIndexBase64
          ? saveBiometricPhotoFile(uid, 'right_index', rightIndexBase64)
          : Promise.resolve(''),
      ]);

      const newUser = {
        id: uid,
        name: cleanName,
        role,
        avatarIcon: selectedAvatar.icon,
        avatarLabel: selectedAvatar.label,
        avatarPhoto: faceBareUri || faceBarePreview,
        faceWithGlasses: faceGlassesSig || null,
        faceGlassesPhoto: faceGlassesUri || '',
        faceWithoutGlasses: faceBareSig,
        faceBarePhoto: faceBareUri || '',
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
        thumbnail: faceBarePreview,
        hasGlassesTemplate: Boolean(faceGlassesSig),
        hasLeftIndex: Boolean(leftIndexSig),
        hasRightIndex: Boolean(rightIndexSig),
        faceHash: faceBareSig.hash,
        leftIndexHash: leftIndexSig?.hash || '',
        rightIndexHash: rightIndexSig?.hash || '',
        createdAt: newUser.createdAt,
      };

      const syncThumbPhotos = {
        avatarPhoto: faceBarePreview,
        faceBarePhoto: faceBarePreview,
        faceGlassesPhoto: faceGlassesPreview || '',
        leftIndexPhoto: leftIndexPreview || '',
        rightIndexPhoto: rightIndexPreview || '',
      };

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      await onCreateAccount(newUser, enrolledPacket, syncThumbPhotos);

      if (mountedRef.current) {
        setNameInput('');
        setEnrollStep(1);
        setFaceBareSig(null);
        setFaceBarePreview('');
        setFaceBareBase64('');
        setFaceGlassesSig(null);
        setFaceGlassesPreview('');
        setFaceGlassesBase64('');
        setLeftIndexSig(null);
        setLeftIndexPreview('');
        setLeftIndexBase64('');
        setRightIndexSig(null);
        setRightIndexPreview('');
        setRightIndexBase64('');
      }
    } finally {
      if (mountedRef.current) setIsCapturing(false);
    }
  }, [
    nameInput,
    faceBareSig,
    faceBareBase64,
    faceBarePreview,
    faceGlassesSig,
    faceGlassesBase64,
    faceGlassesPreview,
    leftIndexSig,
    leftIndexBase64,
    leftIndexPreview,
    rightIndexSig,
    rightIndexBase64,
    rightIndexPreview,
    users.length,
    isAdminRole,
    selectedAvatar,
    onCreateAccount,
  ]);

  // Verify live camera frame against selected real operator (auto-scan + [CAPTURE & VERIFY NOW])
  const verifyLoginFrame = useCallback(
    async (isManual = false) => {
      if (tab !== 'LOGIN' || !selectedProfile || !isAccessEnabled || !hasPermission || !cameraReady) {
        return;
      }
      if (scanInFlightRef.current) return;
      if (!isManual && Date.now() < stageCooldownUntilRef.current) return;

      scanInFlightRef.current = true;
      if (isManual) setIsVerifyingManual(true);

      try {
        const sample = await captureCameraSample(loginStage === 'FACE' ? 'LF' : 'LI');
        if (!mountedRef.current) return;

        if (!sample) {
          if (isManual) {
            setLoginFeedback('CAMERA FRAME EMPTY — ENSURE LENS IS UNCOVERED');
          }
          return;
        }

        if (loginStage === 'FACE') {
          const threshold = isManual ? 0.62 : 0.68;
          const res = matchFaceFraming(sample.sig, selectedProfile, threshold);
          setMatchConfidence(res.confidence || 0);

          if (res.matched) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
            setVerifiedEyewearBadge(res.badge);
            setEyewearState(res.eyewearState);
            setLoginStage('INDEX');
            stageCooldownUntilRef.current = Date.now() + 950;
            setLoginFeedback(
              `${res.badge} (${Math.round(res.confidence * 100)}%) — NOW SHOW L/R INDEX HAND SIGN`
            );
          } else {
            setLoginFeedback(
              `STAGE 1 FACE MATCH ${Math.round((res.confidence || 0) * 100)}% — ALIGN FACE`
            );
            if (isManual) {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
            }
          }
        } else if (loginStage === 'INDEX') {
          const threshold = isManual ? 0.61 : 0.66;
          const res = matchIndexFraming(sample.sig, selectedProfile, threshold);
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
              `STAGE 2 HAND MATCH ${Math.round((res.confidence || 0) * 100)}% — HOLD L/R INDEX STEADY`
            );
            if (isManual) {
              onLogSecurityEvent({
                type: 'LOGIN_FAILED',
                userName: selectedProfile.name,
                detail: `Index hand sign mismatch (${Math.round((res.confidence || 0) * 100)}%)`,
              });
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
            }
          }
        }
      } finally {
        scanInFlightRef.current = false;
        if (mountedRef.current && isManual) {
          setIsVerifyingManual(false);
        }
      }
    },
    [
      tab,
      selectedProfile,
      isAccessEnabled,
      hasPermission,
      cameraReady,
      captureCameraSample,
      loginStage,
      eyewearState,
      verifiedEyewearBadge,
      onLogSecurityEvent,
      onLoginSuccess,
    ]
  );

  // Throttled serialized 600ms auto-scan loop during active LOGIN
  useEffect(() => {
    if (
      tab !== 'LOGIN' ||
      !selectedProfile ||
      !isAccessEnabled ||
      !hasPermission ||
      !cameraReady
    ) {
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
      return;
    }

    let cancelled = false;
    const scheduleNext = () => {
      if (cancelled) return;
      scanTimerRef.current = setTimeout(async () => {
        if (cancelled) return;
        await verifyLoginFrame(false);
        scheduleNext();
      }, AUTO_SCAN_INTERVAL_MS);
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (scanTimerRef.current) clearTimeout(scanTimerRef.current);
    };
  }, [tab, selectedProfile, isAccessEnabled, hasPermission, cameraReady, verifyLoginFrame]);

  const visorBadge =
    !isAccessEnabled
      ? 'PRIVACY LOCK: ACCESS CUT'
      : !hasPermission
      ? 'CAMERA ACCESS REQUIRED'
      : tab === 'LOGIN'
      ? verifiedEyewearBadge ||
        (loginStage === 'FACE'
          ? 'STAGE 1/2 // FACE SCAN'
          : 'STAGE 2/2 // L/R INDEX SCAN')
      : enrollStep === 1
      ? 'CREATE STEP 1 // FACE CAPTURE'
      : 'CREATE STEP 2 // L/R INDEX SIGN';

  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight || 24 : 44;

  return (
    <View style={[styles.root, { paddingTop: topInset }]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>[+] S.A.D. // BIOMETRIC GATEWAY</Text>
        <Text style={styles.headerSub}>REAL CAMERA 2-STAGE VERIFICATION • ZERO BYPASS</Text>
      </View>

      <PrivacyControlCard compact style={{ width: '94%', alignSelf: 'center', marginBottom: 6 }} />

      <View style={styles.tabBar}>
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setTab('LOGIN');
            setLoginStage('FACE');
            setVerifiedEyewearBadge(null);
            setMatchConfidence(0);
            setLoginFeedback('ALIGN REAL FACE INSIDE VISOR OR TAP [CAPTURE & VERIFY NOW]');
          }}
          style={[styles.tabBtn, tab === 'LOGIN' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'LOGIN' && styles.tabTextActive]}>
            [LOGIN] ({users.length})
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setTab('CREATE');
            setEnrollStep(1);
          }}
          style={[styles.tabBtn, tab === 'CREATE' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'CREATE' && styles.tabTextActive]}>
            [CREATE ACCOUNT]
          </Text>
        </TouchableOpacity>
      </View>

      {/* Lightweight Native CameraView Visor (no heavy per-frame MediaPipe JS loops) */}
      <View style={styles.visorWrap}>
        <View style={styles.visorShadow} pointerEvents="none" />
        <View
          style={[
            styles.visorShell,
            !isAccessEnabled && { borderColor: COLORS.alert },
          ]}
        >
          {!isAccessEnabled ? (
            <View style={styles.permCard}>
              <Text style={[styles.permTitle, { color: COLORS.alert }]}>
                [+] PRIVACY LOCK // CAMERA OFF
              </Text>
              <Text style={styles.permSub}>
                Enable PHONE ACCESS above to turn on front/back camera biometrics.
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
                Grant camera access for real operator face and index hand enrollment.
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
              ref={camRef}
              facing={facing}
              animateShutter={false}
              onCameraReady={() => setCameraReady(true)}
              style={StyleSheet.absoluteFill}
            />
          )}

          {/* Crisp HUD Corner Reticles + Top Status Badge */}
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
                      : cameraReady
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
                MATCH: {Math.round(matchConfidence * 100)}% • 600ms SCAN
              </Text>
            </View>
          )}
        </View>
      </View>

      <ScrollView
        style={styles.panelScroll}
        contentContainerStyle={styles.panelContent}
        keyboardShouldPersistTaps="handled"
      >
        {tab === 'LOGIN' ? (
          users.length === 0 ? (
            <TacticalBlock borderColor={COLORS.amber} padding={14}>
              <Text style={styles.blockTitle}>NO REAL OPERATORS ENROLLED</Text>
              <Text style={styles.blockSub}>
                Local vault (@sad_real_operators) is empty. Enroll your real Face and L/R Index Hand Sign in [CREATE ACCOUNT].
              </Text>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setTab('CREATE');
                  setEnrollStep(1);
                }}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>OPEN [CREATE ACCOUNT]</Text>
              </TouchableOpacity>
            </TacticalBlock>
          ) : (
            <TacticalBlock padding={12}>
              <Text style={styles.sectionLabel}>ENROLLED REAL OPERATORS</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.profileRow}
              >
                {users.map((u) => {
                  const active = selectedProfile?.id === u.id;
                  return (
                    <TouchableOpacity
                      key={u.id}
                      activeOpacity={0.82}
                      onPress={() => {
                        Haptics.selectionAsync().catch(() => {});
                        setSelectedUserId(u.id);
                        setLoginStage('FACE');
                        setVerifiedEyewearBadge(null);
                        setMatchConfidence(0);
                        setLoginFeedback('STAGE 1/2: ALIGN FACE OR TAP [CAPTURE & VERIFY NOW]');
                      }}
                      style={[styles.profileChip, active && styles.profileChipActive]}
                    >
                      <View style={styles.profileHead}>
                        {u.avatarPhoto ? (
                          <Image source={{ uri: u.avatarPhoto }} style={styles.avatarThumbSm} />
                        ) : (
                          <Text style={styles.avatarEmoji}>{u.avatarIcon || '⚡'}</Text>
                        )}
                        <View>
                          <Text style={[styles.profileName, active && { color: COLORS.accent }]}>
                            {u.name}
                          </Text>
                          <Text style={styles.profileRole}>{u.role}</Text>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              <View style={styles.statusBox}>
                <Text style={styles.statusMain}>
                  {loginStage === 'FACE'
                    ? 'STAGE 1/2 // REAL FACE MATCH'
                    : 'STAGE 2/2 // REAL L/R INDEX HAND SIGN MATCH'}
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
                disabled={isVerifyingManual || !isAccessEnabled || !hasPermission}
                onPress={() => verifyLoginFrame(true)}
                style={[
                  styles.verifyNowBtn,
                  (!isAccessEnabled || !hasPermission) && styles.btnDisabled,
                ]}
              >
                <Text style={styles.verifyNowText}>
                  {isVerifyingManual
                    ? 'VERIFYING CAMERA FRAME...'
                    : `[CAPTURE & VERIFY NOW] (${loginStage === 'FACE' ? 'STAGE 1/2' : 'STAGE 2/2'})`}
                </Text>
              </TouchableOpacity>
            </TacticalBlock>
          )
        ) : (
          <TacticalBlock borderColor={COLORS.accent} padding={12}>
            <View style={styles.stepHeader}>
              <Text style={styles.blockTitle}>
                {enrollStep === 1
                  ? 'STEP 1/2 // NAME + FACE ENROLLMENT'
                  : 'STEP 2/2 // L/R INDEX HAND SIGN'}
              </Text>
              <Text style={styles.stepCounter}>{enrollStep}/2</Text>
            </View>

            {enrollStep === 1 ? (
              <View style={styles.stepBody}>
                <TextInput
                  value={nameInput}
                  onChangeText={setNameInput}
                  placeholder="Enter Real Operator Name (Required)"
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

                <View style={styles.thumbGrid}>
                  <View style={styles.slotCard}>
                    {faceBarePreview ? (
                      <Image source={{ uri: faceBarePreview }} style={styles.slotImg} />
                    ) : (
                      <View style={styles.slotEmpty}>
                        <Text style={styles.slotEmptyText}>NO PHOTO</Text>
                      </View>
                    )}
                    <Text style={styles.slotLabel}>BARE FACE (REQ)</Text>
                    <TouchableOpacity
                      activeOpacity={0.82}
                      disabled={isCapturing}
                      onPress={() => handleCaptureEnrollmentSlot('BARE_FACE')}
                      style={[
                        styles.captureBtn,
                        faceBareSig && styles.captureBtnDone,
                      ]}
                    >
                      <Text style={styles.captureBtnText}>
                        {faceBareSig ? 'RETAKE BARE' : 'CAPTURE BARE'}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.slotCard}>
                    {faceGlassesPreview ? (
                      <Image source={{ uri: faceGlassesPreview }} style={styles.slotImg} />
                    ) : (
                      <View style={styles.slotEmpty}>
                        <Text style={styles.slotEmptyText}>OPTIONAL</Text>
                      </View>
                    )}
                    <Text style={styles.slotLabel}>GLASSES (OPT)</Text>
                    <TouchableOpacity
                      activeOpacity={0.82}
                      disabled={isCapturing}
                      onPress={() => handleCaptureEnrollmentSlot('GLASSES_FACE')}
                      style={[
                        styles.captureBtn,
                        styles.captureBtnAmber,
                        faceGlassesSig && styles.captureBtnDone,
                      ]}
                    >
                      <Text style={[styles.captureBtnText, { color: COLORS.amber }]}>
                        {faceGlassesSig ? 'RETAKE GLASSES' : 'CAPTURE GLASSES'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <Text style={styles.enrollStatusText}>{enrollStatus}</Text>

                <TouchableOpacity
                  activeOpacity={0.82}
                  disabled={!faceBareSig || !nameInput.trim()}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setEnrollStep(2);
                    setEnrollStatus('CAPTURE LEFT AND/OR RIGHT INDEX HAND SIGN');
                  }}
                  style={[
                    styles.primaryBtn,
                    (!faceBareSig || !nameInput.trim()) && styles.btnDisabled,
                  ]}
                >
                  <Text style={styles.primaryBtnText}>
                    NEXT: STEP 2 L/R INDEX HAND SIGN →
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.stepBody}>
                <View style={styles.thumbGrid}>
                  <View style={styles.slotCard}>
                    {leftIndexPreview ? (
                      <Image source={{ uri: leftIndexPreview }} style={styles.slotImg} />
                    ) : (
                      <View style={styles.slotEmpty}>
                        <Text style={styles.slotEmptyText}>LEFT SIGN</Text>
                      </View>
                    )}
                    <Text style={styles.slotLabel}>LEFT INDEX</Text>
                    <TouchableOpacity
                      activeOpacity={0.82}
                      disabled={isCapturing}
                      onPress={() => handleCaptureEnrollmentSlot('LEFT_INDEX')}
                      style={[
                        styles.captureBtn,
                        styles.captureBtnAmber,
                        leftIndexSig && styles.captureBtnDone,
                      ]}
                    >
                      <Text style={[styles.captureBtnText, { color: COLORS.amber }]}>
                        {leftIndexSig ? 'RETAKE LEFT' : 'CAPTURE LEFT'}
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.slotCard}>
                    {rightIndexPreview ? (
                      <Image source={{ uri: rightIndexPreview }} style={styles.slotImg} />
                    ) : (
                      <View style={styles.slotEmpty}>
                        <Text style={styles.slotEmptyText}>RIGHT SIGN</Text>
                      </View>
                    )}
                    <Text style={styles.slotLabel}>RIGHT INDEX</Text>
                    <TouchableOpacity
                      activeOpacity={0.82}
                      disabled={isCapturing}
                      onPress={() => handleCaptureEnrollmentSlot('RIGHT_INDEX')}
                      style={[
                        styles.captureBtn,
                        styles.captureBtnAmber,
                        rightIndexSig && styles.captureBtnDone,
                      ]}
                    >
                      <Text style={[styles.captureBtnText, { color: COLORS.amber }]}>
                        {rightIndexSig ? 'RETAKE RIGHT' : 'CAPTURE RIGHT'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <Text style={styles.enrollStatusText}>{enrollStatus}</Text>

                <View style={styles.stepActionRow}>
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setEnrollStep(1);
                    }}
                    style={[styles.secondaryBtn, { flex: 0.42 }]}
                  >
                    <Text style={styles.secondaryBtnText}>← BACK</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.82}
                    disabled={isCapturing || (!leftIndexSig && !rightIndexSig)}
                    onPress={handleCompleteEnrollment}
                    style={[
                      styles.primaryBtn,
                      { flex: 0.58 },
                      (isCapturing || (!leftIndexSig && !rightIndexSig)) && styles.btnDisabled,
                    ]}
                  >
                    <Text style={styles.primaryBtnText}>
                      {isCapturing ? 'SAVING...' : 'COMPLETE ENROLLMENT'}
                    </Text>
                  </TouchableOpacity>
                </View>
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
    paddingHorizontal: 14,
    paddingTop: 4,
    paddingBottom: 6,
  },
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  headerSub: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    letterSpacing: 0.6,
    marginTop: 2,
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
    height: '33%',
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
    margin: 26,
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
  panelScroll: {
    flex: 1,
    marginTop: 10,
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
  profileRow: {
    gap: 8,
    paddingBottom: 6,
  },
  profileChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blockAlt,
  },
  profileChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  profileHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  avatarThumbSm: {
    width: 24,
    height: 24,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: COLORS.accent,
  },
  avatarEmoji: {
    fontSize: 15,
  },
  profileName: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  profileRole: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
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
  thumbGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  slotCard: {
    flex: 1,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 8,
    alignItems: 'center',
    gap: 5,
  },
  slotImg: {
    width: '100%',
    height: 62,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
  },
  slotEmpty: {
    width: '100%',
    height: 62,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotEmptyText: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  slotLabel: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  captureBtn: {
    width: '100%',
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingVertical: 7,
    alignItems: 'center',
  },
  captureBtnAmber: {
    backgroundColor: COLORS.amberSoft,
    borderColor: COLORS.amber,
  },
  captureBtnDone: {
    borderColor: COLORS.accent,
    backgroundColor: '#193533',
  },
  captureBtnText: {
    color: COLORS.accent,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  enrollStatusText: {
    color: COLORS.amber,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '800',
    textAlign: 'center',
  },
  stepActionRow: {
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtn: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  secondaryBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  btnDisabled: {
    opacity: 0.45,
  },
});
