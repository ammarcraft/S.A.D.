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
import { useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { AVATAR_PRESETS, COLORS } from '../constants/theme';
import SpatialVisor from './SpatialVisor';
import PrivacyControlCard from './PrivacyControlCard';
import { SegmentedBar, TacticalBlock } from './TacticalBlock';
import { usePrivacy } from '../context/PrivacyContext';
import {
  buildFaceTemplate,
  buildIndexTemplate,
  matchFaceAgainstProfile,
  matchIndexAgainstProfile,
} from '../utils/biometricMath';

const HOLD_REQUIRED_MS = 1200;

/**
 * Dual-State Spatial Biometric Auth System ("S.A.D. // BIOMETRIC GATEWAY").
 * Enforces real 1.2s steady-hold captures + PNG snapshots for Face (With/Without Glasses),
 * mandatory Left & Right Index Finger scans with skeleton overlay, and Avatar/Logo selection.
 */
export default function BiometricGateway({
  users,
  initialTab = 'LOGIN',
  onCreateAccount,
  onLoginSuccess,
  onLogSecurityEvent,
}) {
  const { isAccessEnabled } = usePrivacy();
  const [permission, requestPermission] = useCameraPermissions();
  const hasPermission = permission?.granted === true;

  const [tab, setTab] = useState(initialTab);
  const [facing, setFacing] = useState('front');
  const visorRef = useRef(null);
  const autoRequestedRef = useRef(false);

  const [liveTelemetry, setLiveTelemetry] = useState({
    faceCount: 0,
    faceRatio: null,
    handDetected: false,
    handedness: null,
    indexExtended: false,
    indexRatio: null,
  });

  // LOGIN state
  const [selectedUserId, setSelectedUserId] = useState(users[0]?.id || null);
  const [loginStage, setLoginStage] = useState('FACE'); // 'FACE' | 'INDEX'
  const [verifiedEyewearBadge, setVerifiedEyewearBadge] = useState(null);
  const [eyewearState, setEyewearState] = useState('BARE_FACE');
  const [loginFeedback, setLoginFeedback] = useState('ALIGN FACE INSIDE VISOR');

  // CREATE ACCOUNT 5-Step state: 1 Identity+Avatar, 2 Face+Glasses, 3 Face Bare, 4 Left Index, 5 Right Index
  const [enrollStep, setEnrollStep] = useState(1);
  const [nameInput, setNameInput] = useState('');
  const [isAdminRole, setIsAdminRole] = useState(users.length === 0);
  const [selectedAvatar, setSelectedAvatar] = useState(AVATAR_PRESETS[0]);
  const [avatarPhoto, setAvatarPhoto] = useState('');
  const [faceWithGlasses, setFaceWithGlasses] = useState(null);
  const [faceGlassesPhoto, setFaceGlassesPhoto] = useState('');
  const [faceWithoutGlasses, setFaceWithoutGlasses] = useState(null);
  const [faceBarePhoto, setFaceBarePhoto] = useState('');
  const [leftIndexSig, setLeftIndexSig] = useState(null);
  const [leftIndexPhoto, setLeftIndexPhoto] = useState('');
  const [holdProgress, setHoldProgress] = useState(0);

  const holdStartRef = useRef(null);
  const lastLoginAttemptAtRef = useRef(0);
  const enrollLockRef = useRef(false);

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
    if (!isAccessEnabled) return;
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
    setFacing((prev) => (prev === 'front' ? 'back' : 'front'));
  }, []);

  useEffect(() => {
    setTab(initialTab);
    setEnrollStep(1);
    setHoldProgress(0);
    holdStartRef.current = null;
    enrollLockRef.current = false;
  }, [initialTab]);

  useEffect(() => {
    if (users.length > 0 && !users.some((u) => u.id === selectedUserId)) {
      setSelectedUserId(users[0].id);
    }
    if (users.length === 0) {
      setIsAdminRole(true);
    }
  }, [users, selectedUserId]);

  const selectedProfile = users.find((u) => u.id === selectedUserId) || users[0] || null;

  const resetHold = () => {
    holdStartRef.current = null;
    setHoldProgress(0);
  };

  const handleVisorMessage = (msg) => {
    if (msg.type !== 'BIOMETRIC_FRAME') return;
    setLiveTelemetry({
      faceCount: msg.faceCount || 0,
      faceRatio: msg.faceRatio || null,
      handDetected: Boolean(msg.handDetected),
      handedness: msg.handedness || null,
      indexExtended: Boolean(msg.indexExtended),
      indexRatio: msg.indexRatio || null,
    });
  };

  const handleCapturePhotoAvatar = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (!visorRef.current) return;
    const snap = await visorRef.current.captureSnapshot(false);
    if (snap) {
      setAvatarPhoto(snap);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
  };

  // Enforced 1.2s steady-hold enrollment sampler (Steps 2A, 2B, 3, 4)
  useEffect(() => {
    if (tab !== 'CREATE' || enrollStep === 1 || enrollLockRef.current) return;

    let validSample = null;
    if (enrollStep === 2 || enrollStep === 3) {
      if (liveTelemetry.faceCount === 1 && liveTelemetry.faceRatio) {
        validSample = liveTelemetry.faceRatio;
      }
    } else if (enrollStep === 4) {
      if (
        liveTelemetry.handDetected &&
        liveTelemetry.handedness === 'Left' &&
        liveTelemetry.indexExtended &&
        liveTelemetry.indexRatio
      ) {
        validSample = liveTelemetry.indexRatio;
      }
    } else if (enrollStep === 5) {
      if (
        liveTelemetry.handDetected &&
        liveTelemetry.handedness === 'Right' &&
        liveTelemetry.indexExtended &&
        liveTelemetry.indexRatio
      ) {
        validSample = liveTelemetry.indexRatio;
      }
    }

    if (!validSample) {
      resetHold();
      return;
    }

    const now = Date.now();
    if (!holdStartRef.current) {
      holdStartRef.current = now;
    }
    const elapsed = now - holdStartRef.current;
    setHoldProgress(Math.min(1, elapsed / HOLD_REQUIRED_MS));

    if (elapsed >= HOLD_REQUIRED_MS) {
      enrollLockRef.current = true;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

      (async () => {
        try {
          const includeOverlay = enrollStep === 4 || enrollStep === 5;
          const snap = visorRef.current
            ? await visorRef.current.captureSnapshot(includeOverlay)
            : '';

          if (enrollStep === 2) {
            setFaceWithGlasses(buildFaceTemplate(validSample, 'FG'));
            setFaceGlassesPhoto(snap || '');
            resetHold();
            setEnrollStep(3);
          } else if (enrollStep === 3) {
            setFaceWithoutGlasses(buildFaceTemplate(validSample, 'FB'));
            setFaceBarePhoto(snap || '');
            resetHold();
            setEnrollStep(4);
          } else if (enrollStep === 4) {
            setLeftIndexSig(buildIndexTemplate(validSample, 'Left'));
            setLeftIndexPhoto(snap || '');
            resetHold();
            setEnrollStep(5);
          } else if (enrollStep === 5) {
            const rightTpl = buildIndexTemplate(validSample, 'Right');
            const cleanName = nameInput.trim() || `Operator ${users.length + 1}`;
            const role = users.length === 0 || isAdminRole ? 'SUPER_ADMIN' : 'OPERATOR';
            const newUser = {
              id: `usr-${Date.now()}`,
              name: cleanName,
              role,
              avatarIcon: selectedAvatar.icon,
              avatarLabel: selectedAvatar.label,
              avatarPhoto: avatarPhoto || snap || '',
              faceWithGlasses,
              faceGlassesPhoto,
              faceWithoutGlasses,
              faceBarePhoto,
              leftIndexSignature: leftIndexSig,
              leftIndexPhoto,
              rightIndexSignature: rightTpl,
              rightIndexPhoto: snap || '',
              permissions: {
                airMouse: true,
                teleport: true,
                deskMute: true,
                admin: role === 'SUPER_ADMIN',
              },
              createdAt: new Date().toISOString(),
            };
            resetHold();
            onCreateAccount(newUser);
            setEnrollStep(1);
            setNameInput('');
            setAvatarPhoto('');
            setFaceWithGlasses(null);
            setFaceGlassesPhoto('');
            setFaceWithoutGlasses(null);
            setFaceBarePhoto('');
            setLeftIndexSig(null);
            setLeftIndexPhoto('');
          }
        } finally {
          setTimeout(() => {
            enrollLockRef.current = false;
          }, 300);
        }
      })();
    }
  }, [
    tab,
    enrollStep,
    liveTelemetry,
    nameInput,
    isAdminRole,
    selectedAvatar,
    avatarPhoto,
    users.length,
    faceWithGlasses,
    faceGlassesPhoto,
    faceWithoutGlasses,
    faceBarePhoto,
    leftIndexSig,
    leftIndexPhoto,
    onCreateAccount,
  ]);

  // Live Login Verification
  useEffect(() => {
    if (tab !== 'LOGIN' || !selectedProfile) return;
    const now = Date.now();
    if (now - lastLoginAttemptAtRef.current < 400) return;

    if (loginStage === 'FACE' && liveTelemetry.faceRatio) {
      lastLoginAttemptAtRef.current = now;
      const res = matchFaceAgainstProfile(liveTelemetry.faceRatio, selectedProfile);
      if (res && res.matched) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        setVerifiedEyewearBadge(res.badge);
        setEyewearState(res.eyewearState);
        setLoginStage('INDEX');
        setLoginFeedback(`${res.badge} -> SHOW LEFT OR RIGHT INDEX`);
      } else {
        setLoginFeedback('ALIGN FACE FOR MATCH (GLASSES OR BARE)');
      }
    } else if (
      loginStage === 'INDEX' &&
      liveTelemetry.handDetected &&
      liveTelemetry.indexExtended &&
      liveTelemetry.indexRatio
    ) {
      lastLoginAttemptAtRef.current = now;
      const res = matchIndexAgainstProfile(
        liveTelemetry.indexRatio,
        liveTelemetry.handedness,
        selectedProfile
      );
      if (res && res.matched) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        const eventType =
          eyewearState === 'WITH_GLASSES' ? 'LOGIN_WITH_GLASSES' : 'LOGIN_BARE_FACE';
        onLogSecurityEvent({
          type: eventType,
          userName: selectedProfile.name,
          detail: `${verifiedEyewearBadge || 'FACE OK'} + ${res.hand.toUpperCase()} INDEX`,
        });
        onLoginSuccess(selectedProfile, eyewearState);
      } else {
        onLogSecurityEvent({
          type: 'LOGIN_FAILED',
          userName: selectedProfile.name,
          detail: 'Index finger biometric mismatch',
        });
        setLoginFeedback('INDEX SIGNATURE MISMATCH — HOLD INDEX STEADY');
      }
    }
  }, [
    tab,
    loginStage,
    selectedProfile,
    liveTelemetry,
    eyewearState,
    verifiedEyewearBadge,
    onLoginSuccess,
    onLogSecurityEvent,
  ]);

  const handleDemoBypassLogin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (!selectedProfile) {
      const demoUser = {
        id: `usr-${Date.now()}`,
        name: 'Operator',
        role: 'SUPER_ADMIN',
        avatarIcon: '⚡',
        avatarLabel: '[⚡ STARK]',
        avatarPhoto: '',
        faceWithGlasses: null,
        faceGlassesPhoto: '',
        faceWithoutGlasses: buildFaceTemplate(
          { interOcular: 0.428, bridgeToChin: 0.514, mouthWidth: 0.362 },
          'FB'
        ),
        faceBarePhoto: '',
        leftIndexSignature: buildIndexTemplate(
          { r56: 0.442, r67: 0.312, r78: 0.254, palmWidth: 0.145 },
          'Left'
        ),
        leftIndexPhoto: '',
        rightIndexSignature: buildIndexTemplate(
          { r56: 0.448, r67: 0.316, r78: 0.258, palmWidth: 0.145 },
          'Right'
        ),
        rightIndexPhoto: '',
        permissions: { airMouse: true, teleport: true, deskMute: true, admin: true },
        createdAt: new Date().toISOString(),
      };
      onCreateAccount(demoUser);
      return;
    }

    const fallbackEyewear = selectedProfile.faceWithGlasses ? 'WITH_GLASSES' : 'BARE_FACE';
    const eventType =
      fallbackEyewear === 'WITH_GLASSES' ? 'LOGIN_WITH_GLASSES' : 'LOGIN_BARE_FACE';
    onLogSecurityEvent({
      type: eventType,
      userName: selectedProfile.name,
      detail: 'Quick Demo Unlock',
    });
    onLoginSuccess(selectedProfile, fallbackEyewear, 'DEMO UNLOCK');
  };

  const isIndexStep =
    (tab === 'CREATE' && (enrollStep === 4 || enrollStep === 5)) ||
    (tab === 'LOGIN' && loginStage === 'INDEX');

  const visorBadge =
    tab === 'LOGIN'
      ? verifiedEyewearBadge ||
        (liveTelemetry.faceCount > 0 ? 'FACE LOCKED' : 'SCANNING OPTICS')
      : enrollStep === 1
      ? 'STEP 1 // IDENTITY + AVATAR'
      : enrollStep === 2
      ? 'STEP 2A // FACE WITH GLASSES'
      : enrollStep === 3
      ? 'STEP 2B // BARE FACE'
      : enrollStep === 4
      ? `STEP 3 // LEFT INDEX (${liveTelemetry.handedness || '--'})`
      : `STEP 4 // RIGHT INDEX (${liveTelemetry.handedness || '--'})`;

  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight || 24 : 44;

  return (
    <View style={[styles.root, { paddingTop: topInset }]}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>[+] S.A.D. // BIOMETRIC GATEWAY</Text>
        <Text style={styles.headerSub}>DUAL-STATE EYEWEAR + L/R INDEX + PHOTO VAULT</Text>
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
            resetHold();
          }}
          style={[styles.tabBtn, tab === 'LOGIN' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'LOGIN' && styles.tabTextActive]}>
            [LOGIN]
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setTab('CREATE');
            setEnrollStep(1);
            resetHold();
          }}
          style={[styles.tabBtn, tab === 'CREATE' && styles.tabBtnActive]}
        >
          <Text style={[styles.tabText, tab === 'CREATE' && styles.tabTextActive]}>
            [CREATE ACCOUNT]
          </Text>
        </TouchableOpacity>
      </View>

      <SpatialVisor
        ref={visorRef}
        mode="AUTH"
        fps={10}
        facing={facing}
        onToggleFacing={handleToggleFacing}
        authActive={true}
        authHighlightIndex={isIndexStep}
        voiceEnabled={false}
        statusBadgeText={visorBadge}
        onVisorMessage={handleVisorMessage}
        customHeightStyle={styles.gatewayVisor}
      >
        {isIndexStep && liveTelemetry.indexRatio && (
          <View pointerEvents="none" style={styles.phalanxHud}>
            <Text style={styles.phalanxHudText}>
              HAND:{liveTelemetry.handedness || '--'} | L1:{liveTelemetry.indexRatio.r56.toFixed(2)} L2:{liveTelemetry.indexRatio.r67.toFixed(2)} L3:{liveTelemetry.indexRatio.r78.toFixed(2)}
            </Text>
          </View>
        )}
      </SpatialVisor>

      {/* Camera Utility Strip: Switch Front/Back Cam + Quick Demo Unlock (+ Enable Camera if denied) */}
      <View style={styles.camUtilityRow}>
        {!hasPermission && (
          <TouchableOpacity
            activeOpacity={0.82}
            onPress={handleEnableCameraAccess}
            style={[styles.utilBtn, styles.utilBtnTeal]}
          >
            <Text style={[styles.utilBtnText, { color: COLORS.accent }]}>
              [ENABLE CAMERA ACCESS]
            </Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={handleToggleFacing}
          style={styles.utilBtn}
        >
          <Text style={styles.utilBtnText}>
            [SWITCH FRONT / BACK CAM] ({facing.toUpperCase()})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={handleDemoBypassLogin}
          style={[styles.utilBtn, styles.utilBtnAmber]}
        >
          <Text style={[styles.utilBtnText, { color: COLORS.amber }]}>
            [QUICK DEMO UNLOCK]
          </Text>
        </TouchableOpacity>
      </View>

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
                Enroll the primary Super Admin operator with Avatar, Face, and Left/Right Index PNG snapshots.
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
                <Text style={styles.primaryBtnText}>START 5-STEP ENROLLMENT</Text>
              </TouchableOpacity>
            </TacticalBlock>
          ) : (
            <TacticalBlock padding={12}>
              <Text style={styles.sectionLabel}>ENROLLED OPERATORS</Text>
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
                        setLoginFeedback('ALIGN FACE INSIDE VISOR');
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
                    ? 'STAGE 1/2 // FACE MATCH (GLASSES OR BARE)'
                    : 'STAGE 2/2 // SHOW LEFT OR RIGHT INDEX'}
                </Text>
                <Text style={styles.statusSub}>{loginFeedback}</Text>
              </View>

              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleDemoBypassLogin}
                style={styles.bypassBtn}
              >
                <Text style={styles.bypassText}>Demo Bypass (Low Light)</Text>
              </TouchableOpacity>
            </TacticalBlock>
          )
        ) : (
          <TacticalBlock borderColor={COLORS.accent} padding={12}>
            <View style={styles.stepHeader}>
              <Text style={styles.blockTitle}>
                {enrollStep === 1 && 'STEP 1 // IDENTITY & AVATAR'}
                {enrollStep === 2 && 'STEP 2A // FACE WITH GLASSES'}
                {enrollStep === 3 && 'STEP 2B // BARE FACE SCAN'}
                {enrollStep === 4 && 'STEP 3 // LEFT INDEX (MANDATORY)'}
                {enrollStep === 5 && 'STEP 4 // RIGHT INDEX (MANDATORY)'}
              </Text>
              <Text style={styles.stepCounter}>{enrollStep}/5</Text>
            </View>

            {enrollStep === 1 && (
              <View style={styles.stepBody}>
                <TextInput
                  value={nameInput}
                  onChangeText={setNameInput}
                  placeholder="Enter Operator Name"
                  placeholderTextColor={COLORS.textSecondary}
                  style={styles.textInput}
                />

                {/* 6 Cyber/Tactical Avatar Presets + Capture Photo Avatar */}
                <Text style={styles.sectionLabel}>SELECT LOGO / AVATAR BADGE</Text>
                <View style={styles.avatarGrid}>
                  {AVATAR_PRESETS.map((av) => {
                    const isSel = selectedAvatar.id === av.id;
                    return (
                      <TouchableOpacity
                        key={av.id}
                        activeOpacity={0.8}
                        onPress={() => {
                          Haptics.selectionAsync().catch(() => {});
                          setSelectedAvatar(av);
                        }}
                        style={[styles.avatarPresetBtn, isSel && styles.avatarPresetActive]}
                      >
                        <Text style={[styles.avatarPresetText, isSel && { color: COLORS.amber }]}>
                          {av.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={styles.photoAvatarRow}>
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={handleCapturePhotoAvatar}
                    style={styles.captureAvatarBtn}
                  >
                    <Text style={styles.captureAvatarText}>
                      {avatarPhoto ? 'RETAKE PHOTO AVATAR' : 'Capture Photo Avatar'}
                    </Text>
                  </TouchableOpacity>
                  {avatarPhoto ? (
                    <Image source={{ uri: avatarPhoto }} style={styles.avatarPreview} />
                  ) : (
                    <View style={styles.avatarPlaceholder}>
                      <Text style={{ fontSize: 16 }}>{selectedAvatar.icon}</Text>
                    </View>
                  )}
                </View>

                <View style={styles.roleRow}>
                  <Text style={styles.roleLabel}>
                    SUPER ADMIN ROLE {users.length === 0 ? '(DEFAULT)' : ''}
                  </Text>
                  <Switch
                    value={users.length === 0 ? true : isAdminRole}
                    disabled={users.length === 0}
                    onValueChange={setIsAdminRole}
                    trackColor={{ false: COLORS.border, true: COLORS.accentSoft }}
                    thumbColor={COLORS.accent}
                  />
                </View>

                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    resetHold();
                    setEnrollStep(2);
                  }}
                  style={styles.primaryBtn}
                >
                  <Text style={styles.primaryBtnText}>CONTINUE TO BIOMETRICS</Text>
                </TouchableOpacity>
              </View>
            )}

            {enrollStep === 2 && (
              <View style={styles.stepBody}>
                <Text style={styles.blockSub}>
                  Wear glasses and hold steady 1.2s to capture geometry + PNG snapshot.
                </Text>
                <SegmentedBar
                  progress={holdProgress}
                  color={COLORS.amber}
                  label={liveTelemetry.faceRatio ? 'CAPTURING' : 'NO FACE'}
                />
                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setFaceWithGlasses(null);
                    setFaceGlassesPhoto('');
                    resetHold();
                    setEnrollStep(3);
                  }}
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryBtnText}>Skip (No Glasses)</Text>
                </TouchableOpacity>
              </View>
            )}

            {enrollStep === 3 && (
              <View style={styles.stepBody}>
                <Text style={styles.blockSub}>
                  Remove glasses and look straight into the visor for 1.2s (PNG snapshot saved).
                </Text>
                <SegmentedBar
                  progress={holdProgress}
                  color={COLORS.accent}
                  label={liveTelemetry.faceRatio ? 'CAPTURING' : 'NO FACE'}
                />
              </View>
            )}

            {enrollStep === 4 && (
              <View style={styles.stepBody}>
                <Text style={styles.blockSub}>
                  Show LEFT hand Index Finger extended (Landmarks 5-8 in amber). Hold 1.2s to capture PNG + ratios.
                </Text>
                <SegmentedBar
                  progress={holdProgress}
                  color={COLORS.amber}
                  label={
                    liveTelemetry.handedness === 'Left' && liveTelemetry.indexExtended
                      ? 'LEFT INDEX LOCKING'
                      : 'SHOW LEFT INDEX'
                  }
                />
              </View>
            )}

            {enrollStep === 5 && (
              <View style={styles.stepBody}>
                <Text style={styles.blockSub}>
                  Show RIGHT hand Index Finger extended. Hold 1.2s to lock PNG + sync user to PC Vault!
                </Text>
                <SegmentedBar
                  progress={holdProgress}
                  color={COLORS.amber}
                  label={
                    liveTelemetry.handedness === 'Right' && liveTelemetry.indexExtended
                      ? 'RIGHT INDEX LOCKING'
                      : 'SHOW RIGHT INDEX'
                  }
                />
              </View>
            )}
          </TacticalBlock>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingBottom: 36,
  },
  header: {
    alignItems: 'center',
    paddingVertical: 5,
    gap: 2,
  },
  headerTitle: {
    color: COLORS.accent,
    fontSize: 13.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1.3,
  },
  headerSub: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.9,
  },
  tabBar: {
    flexDirection: 'row',
    width: '94%',
    alignSelf: 'center',
    marginBottom: 8,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 4,
    gap: 4,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 6,
    alignItems: 'center',
  },
  tabBtnActive: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
  },
  tabText: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  tabTextActive: {
    color: COLORS.accent,
  },
  gatewayVisor: {
    height: '34%',
  },
  camUtilityRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    width: '94%',
    alignSelf: 'center',
    gap: 6,
    marginTop: 8,
  },
  utilBtn: {
    flexGrow: 1,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    alignItems: 'center',
  },
  utilBtnTeal: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  utilBtnAmber: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  utilBtnText: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  phalanxHud: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    backgroundColor: 'rgba(28, 32, 41, 0.92)',
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  phalanxHudText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  panelScroll: {
    flex: 1,
    marginTop: 10,
  },
  panelContent: {
    width: '94%',
    alignSelf: 'center',
    paddingBottom: 14,
  },
  sectionLabel: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.8,
    marginTop: 2,
  },
  blockTitle: {
    color: COLORS.amber,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
    marginTop: 4,
  },
  blockSub: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    lineHeight: 15,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  stepCounter: {
    color: COLORS.accent,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  stepBody: {
    gap: 8,
  },
  profileRow: {
    gap: 8,
    marginVertical: 6,
  },
  profileChip: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minWidth: 116,
  },
  profileChipActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  profileHead: {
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
    fontSize: 18,
  },
  profileName: {
    color: COLORS.textPrimary,
    fontSize: 11.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  profileRole: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  avatarGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  avatarPresetBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  avatarPresetActive: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  avatarPresetText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  photoAvatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  captureAvatarBtn: {
    flex: 1,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 6,
    paddingVertical: 8,
    alignItems: 'center',
  },
  captureAvatarText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  avatarPreview: {
    width: 38,
    height: 38,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.accent,
  },
  avatarPlaceholder: {
    width: 38,
    height: 38,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusBox: {
    backgroundColor: COLORS.bg,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    padding: 9,
    gap: 3,
    marginBottom: 8,
  },
  statusMain: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  statusSub: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
  },
  primaryBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingVertical: 9,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: COLORS.accent,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  secondaryBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingVertical: 8,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  bypassBtn: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.border,
    backgroundColor: COLORS.blockAlt,
  },
  bypassText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  textInput: {
    backgroundColor: COLORS.bg,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    color: COLORS.textPrimary,
    fontSize: 12,
    fontFamily: 'monospace',
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  roleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  roleLabel: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
});
