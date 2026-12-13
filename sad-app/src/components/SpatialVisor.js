import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView } from 'expo-camera';
import { WebView } from 'react-native-webview';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { VISOR_HTML } from '../utils/visorHtml';
import { usePrivacy } from '../context/PrivacyContext';
import { useReliableCameraPermission } from '../hooks/useReliableCameraPermission';
import FaceRayTraceOverlay from './FaceRayTraceOverlay';
import HandSkeletonOverlay from './HandSkeletonOverlay';

/**
 * Hacktoberfest-style Modular Bento "Spatial Tactical Visor".
 * - Uses expo-camera useCameraPermissions() + AppState 'active' re-sync
 * - NEVER mounts <CameraView /> or WebView camera until permission?.granted === true
 * - Falls back automatically to native <CameraView facing={facing} /> if WebView getUserMedia is blocked
 * - Provides [ENABLE CAMERA ACCESS] (with Linking.openSettings() fallback) and [SWITCH FRONT / BACK CAM]
 */
const SpatialVisor = forwardRef(function SpatialVisor(
  {
    mode = 'GUARD',
    fps = 3,
    authActive = false,
    authHighlightIndex = false,
    voiceEnabled = false,
    sensitivity = 0.65,
    lastGestureLabel = null,
    facing: controlledFacing,
    onToggleFacing,
    isShieldActive = false,
    authorityLocked = false,
    statusBadgeText = 'OPTIC LIVE',
    onVisorMessage,
    onSendAction,
    customHeightStyle,
    children,
  },
  ref
) {
  const { isAccessEnabled, setAccessEnabled } = usePrivacy();
  const { hasCameraPermission: hasPermission, requestOrOpenSettings } =
    useReliableCameraPermission({ autoRequestWhen: isAccessEnabled });

  const [internalFacing, setInternalFacing] = useState('front');
  const facing = controlledFacing || internalFacing;

  const [webReady, setWebReady] = useState(false);
  const [webCamLive, setWebCamLive] = useState(false);
  const [useNativeFallback, setUseNativeFallback] = useState(false);

  const webViewRef = useRef(null);
  const nativeCamRef = useRef(null);
  const padRef = useRef(null);
  const padRectRef = useRef({ w: 320, h: 240 });
  const lastTouchSentRef = useRef(0);
  const touchStartRef = useRef({ time: 0, x: 0, y: 0 });
  const puckPos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const pendingSnapResolversRef = useRef({});
  const snapCounterRef = useRef(0);

  const [touchCoords, setTouchCoords] = useState(null);
  const [visorSize, setVisorSize] = useState({ w: 320, h: 240 });
  const [liveLandmarks, setLiveLandmarks] = useState(null);
  const [livePinchActive, setLivePinchActive] = useState(false);
  const [liveFaceBox, setLiveFaceBox] = useState(null);
  const [guardFaceCount, setGuardFaceCount] = useState(0);
  const [guardFaceBox, setGuardFaceBox] = useState(null);
  const lastGuardTelemetryAtRef = useRef(0);
  const lastHandFrameAtRef = useRef(0);
  const handStreakRef = useRef(0);
  const handConfirmedRef = useRef(false);

  const isClusterOutsideFaceZone = useCallback((lm, alreadyTracking) => {
    if (!Array.isArray(lm) || lm.length < 21) return false;
    const wx = lm[0][0];
    const wy = lm[0][1];
    const palmIdx = [0, 5, 9, 13, 17];
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < palmIdx.length; i++) {
      cx += lm[palmIdx[i]][0];
      cy += lm[palmIdx[i]][1];
    }
    cx /= palmIdx.length;
    cy /= palmIdx.length;
    const tx = lm[8][0];
    const ty = lm[8][1];

    const inFace = (x, y) => x >= 0.28 && x <= 0.72 && y >= 0.12 && y <= 0.58;
    if (!alreadyTracking && (inFace(cx, cy) || inFace(wx, wy))) return false;
    if (inFace(cx, cy) && inFace(wx, wy) && inFace(tx, ty)) return false;
    return true;
  }, []);

  useEffect(() => {
    if (mode !== 'PC_MOUSE') {
      handStreakRef.current = 0;
      handConfirmedRef.current = false;
      setLiveLandmarks(null);
      setLivePinchActive(false);
      setLiveFaceBox(null);
    }
    if (mode !== 'GUARD') {
      setGuardFaceCount(0);
      setGuardFaceBox(null);
    }
  }, [mode]);

  // Clear GUARD face ray-trace overlay cleanly when no telemetry or face disappears
  useEffect(() => {
    if (mode !== 'GUARD' || guardFaceCount === 0) return;
    const guardWatchdog = setInterval(() => {
      if (Date.now() - lastGuardTelemetryAtRef.current > 900) {
        setGuardFaceCount(0);
        setGuardFaceBox(null);
      }
    }, 300);
    return () => clearInterval(guardWatchdog);
  }, [mode, guardFaceCount]);

  // Reset handDetected cleanly within 350ms if hand leaves frame
  useEffect(() => {
    if (!liveLandmarks) return;
    const watchdog = setInterval(() => {
      if (Date.now() - lastHandFrameAtRef.current > 350) {
        handStreakRef.current = 0;
        handConfirmedRef.current = false;
        setLiveLandmarks(null);
        setLivePinchActive(false);
        setLiveFaceBox(null);
        if (onMessageRef.current) {
          onMessageRef.current({ type: 'HAND_LOST' });
        }
      }
    }, 100);
    return () => clearInterval(watchdog);
  }, [liveLandmarks]);

  const onMessageRef = useRef(onVisorMessage);
  onMessageRef.current = onVisorMessage;
  const onSendActionRef = useRef(onSendAction);
  onSendActionRef.current = onSendAction;

  // Safety timeout: if WebView getUserMedia does not report CAMERA_READY in 2.4s, mount native CameraView
  useEffect(() => {
    if (!hasPermission || !isAccessEnabled) {
      setWebCamLive(false);
      setWebReady(false);
      setUseNativeFallback(false);
      return;
    }
    if (webCamLive || useNativeFallback) return;
    const timer = setTimeout(() => {
      if (!webCamLive) {
        setUseNativeFallback(true);
      }
    }, 2400);
    return () => clearTimeout(timer);
  }, [hasPermission, isAccessEnabled, webCamLive, useNativeFallback]);

  const handleEnableCamera = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await requestOrOpenSettings();
    } catch (_e) {}
  }, [requestOrOpenSettings]);

  const handleSwitchFacing = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    if (onToggleFacing) {
      onToggleFacing();
    } else {
      setInternalFacing((f) => (f === 'front' ? 'back' : 'front'));
    }
  }, [onToggleFacing]);

  useImperativeHandle(
    ref,
    () => ({
      captureSnapshot: async (includeOverlay = false) => {
        if (useNativeFallback && nativeCamRef.current) {
          try {
            const pic = await nativeCamRef.current.takePictureAsync({
              base64: true,
              quality: 0.45,
              skipProcessing: true,
            });
            if (pic?.base64) {
              return `data:image/jpeg;base64,${pic.base64}`;
            }
          } catch (_e) {}
          return '';
        }

        return new Promise((resolve) => {
          if (!webViewRef.current || !webReady) {
            resolve('');
            return;
          }
          const reqId = `snap_${Date.now()}_${++snapCounterRef.current}`;
          const timer = setTimeout(() => {
            if (pendingSnapResolversRef.current[reqId]) {
              delete pendingSnapResolversRef.current[reqId];
              resolve('');
            }
          }, 1600);

          pendingSnapResolversRef.current[reqId] = (dataUrl) => {
            clearTimeout(timer);
            resolve(dataUrl || '');
          };

          webViewRef.current.injectJavaScript(
            `window.captureSadSnapshot && window.captureSadSnapshot(${JSON.stringify(reqId)}, ${Boolean(includeOverlay)}); true;`
          );
        });
      },
    }),
    [webReady, useNativeFallback]
  );

  useEffect(() => {
    if (!webReady || !webViewRef.current || useNativeFallback) return;
    const payload = JSON.stringify({
      mode,
      fps,
      facing,
      authActive,
      authHighlightIndex,
      voiceEnabled,
      sensitivity,
    });
    webViewRef.current.injectJavaScript(
      `window.setSadVisorConfig && window.setSadVisorConfig(${payload}); true;`
    );
  }, [mode, fps, facing, authActive, authHighlightIndex, voiceEnabled, sensitivity, webReady, useNativeFallback]);

  const handleWebMessage = (event) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'CAMERA_READY') {
        setWebReady(true);
        setWebCamLive(true);
        setUseNativeFallback(false);
      } else if (msg.type === 'MEDIAPIPE_READY') {
        setWebReady(true);
      } else if (msg.type === 'CAMERA_ERROR') {
        setWebCamLive(false);
        setUseNativeFallback(true);
      }
      if (msg.type === 'SNAPSHOT_CAPTURED' && msg.reqId) {
        const resolver = pendingSnapResolversRef.current[msg.reqId];
        if (resolver) {
          delete pendingSnapResolversRef.current[msg.reqId];
          resolver(msg.dataUrl || '');
        }
        return;
      }
      if (msg.type === 'HAND_FRAME' && Array.isArray(msg.landmarks)) {
        if (!isClusterOutsideFaceZone(msg.landmarks, handConfirmedRef.current)) {
          handStreakRef.current = 0;
          if (handConfirmedRef.current) {
            handConfirmedRef.current = false;
            setLiveLandmarks(null);
            setLivePinchActive(false);
            setLiveFaceBox(null);
            if (onMessageRef.current) {
              onMessageRef.current({ type: 'HAND_LOST' });
            }
          }
          return;
        }
        handStreakRef.current = msg.confirmed ? 3 : handStreakRef.current + 1;
        if (handStreakRef.current < 3) {
          return;
        }
        handConfirmedRef.current = true;
        lastHandFrameAtRef.current = Date.now();
        setLiveLandmarks(msg.landmarks);
        setLivePinchActive(Boolean(msg.pinchActive));
        if (msg.faceBox) setLiveFaceBox(msg.faceBox);
        if (onMessageRef.current) {
          onMessageRef.current({
            type: 'HAND_FRAME',
            confirmed: true,
            landmarks: msg.landmarks,
            pinchActive: Boolean(msg.pinchActive),
          });
        }
        return;
      }
      if (msg.type === 'HAND_LOST') {
        handStreakRef.current = 0;
        handConfirmedRef.current = false;
        setLiveLandmarks(null);
        setLivePinchActive(false);
        setLiveFaceBox(null);
        if (onMessageRef.current) {
          onMessageRef.current({ type: 'HAND_LOST' });
        }
        return;
      }
      if (msg.type === 'GUARD_TELEMETRY') {
        lastGuardTelemetryAtRef.current = Date.now();
        const count = msg.faceCount ?? 0;
        setGuardFaceCount(count);
        setGuardFaceBox(count > 0 ? msg.faceBox || null : null);
      }
      if (onMessageRef.current) {
        onMessageRef.current(msg);
      }
    } catch (_err) {}
  };

  // Low-light touch-drag cursor fallback inside the visor
  const touchFallbackResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () =>
          isAccessEnabled && mode === 'PC_MOUSE' && !authActive && !authorityLocked,
        onMoveShouldSetPanResponder: () =>
          isAccessEnabled && mode === 'PC_MOUSE' && !authActive && !authorityLocked,
        onPanResponderGrant: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          touchStartRef.current = { time: Date.now(), x: locationX, y: locationY };
        },
        onPanResponderMove: (evt) => {
          const { locationX, locationY } = evt.nativeEvent;
          const { w, h } = padRectRef.current;
          const nx = Number(Math.max(0, Math.min(1, locationX / Math.max(1, w))).toFixed(3));
          const ny = Number(Math.max(0, Math.min(1, locationY / Math.max(1, h))).toFixed(3));
          setTouchCoords({ x: nx, y: ny });

          const offsetX = locationX - w / 2;
          const offsetY = locationY - h / 2;
          Animated.spring(puckPos, {
            toValue: { x: offsetX, y: offsetY },
            tension: 220,
            friction: 18,
            useNativeDriver: true,
          }).start();

          const now = Date.now();
          if (now - lastTouchSentRef.current >= 40 && onSendActionRef.current) {
            lastTouchSentRef.current = now;
            onSendActionRef.current({ action: 'CURSOR', x: nx, y: ny });
          }
        },
        onPanResponderRelease: (evt) => {
          const elapsed = Date.now() - touchStartRef.current.time;
          const dist = Math.hypot(
            evt.nativeEvent.locationX - touchStartRef.current.x,
            evt.nativeEvent.locationY - touchStartRef.current.y
          );
          if (elapsed < 230 && dist < 8 && onSendActionRef.current) {
            onSendActionRef.current({ action: 'CLICK' });
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
          }
          setTouchCoords(null);
          Animated.spring(puckPos, {
            toValue: { x: 0, y: 0 },
            tension: 120,
            friction: 14,
            useNativeDriver: true,
          }).start();
        },
      }),
    [mode, authActive, authorityLocked, puckPos]
  );

  return (
    <View style={[styles.shadowWrap, customHeightStyle]}>
      <View style={styles.hardShadow} pointerEvents="none" />
      <View
        ref={padRef}
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          const h = e.nativeEvent.layout.height;
          padRectRef.current = { w, h };
          setVisorSize({ w, h });
        }}
        style={[
          styles.visorShell,
          (isShieldActive || !isAccessEnabled) && styles.visorShellAlert,
        ]}
      >
        {!isAccessEnabled ? (
          <View style={styles.permCard}>
            <Text style={[styles.permTitle, { color: COLORS.alert }]}>
              [+] PRIVACY LOCK // CAMERA PAUSED
            </Text>
            <Text style={styles.permSub}>
              Phone Access is OFF. Camera optics, MediaPipe tracking, and voice listeners are completely shut off.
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
              Allow S.A.D. to access your camera for biometric login and Air Mouse hand tracking.
            </Text>
            <TouchableOpacity
              activeOpacity={0.82}
              onPress={handleEnableCamera}
              style={styles.enableCamBtn}
            >
              <Text style={styles.enableCamText}>[ENABLE CAMERA ACCESS]</Text>
            </TouchableOpacity>
          </View>
        ) : useNativeFallback ? (
          <CameraView
            ref={nativeCamRef}
            facing={facing}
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
              setWebReady(true);
              if (webViewRef.current) {
                const payload = JSON.stringify({
                  mode,
                  fps,
                  facing,
                  authActive,
                  authHighlightIndex,
                  voiceEnabled,
                  sensitivity,
                });
                webViewRef.current.injectJavaScript(
                  `window.setSadVisorConfig && window.setSadVisorConfig(${payload}); true;`
                );
              }
            }}
            onMessage={handleWebMessage}
            style={styles.webView}
          />
        )}

        {/* 01 GUARD Multi-Node Facial Landmark Mesh & Ray-Tracing HUD (Strict Presence Gate) */}
        {isAccessEnabled &&
          hasPermission &&
          mode === 'GUARD' &&
          !authActive &&
          !authorityLocked && (
            <FaceRayTraceOverlay
              width={visorSize.w}
              height={visorSize.h}
              visible={guardFaceCount > 0}
              faceBox={guardFaceBox}
              mismatch={guardFaceCount >= 2}
            />
          )}

        {/* Classic Cyan Face Brackets + 21-Point Teal/Orange Hand Skeleton + Gold Pinch Scope — ONLY when handDetected === true */}
        {isAccessEnabled &&
          hasPermission &&
          mode === 'PC_MOUSE' &&
          !authActive &&
          !authorityLocked && (
            <HandSkeletonOverlay
              width={visorSize.w}
              height={visorSize.h}
              handDetected={Boolean(liveLandmarks && liveLandmarks.length >= 21)}
              landmarks={liveLandmarks}
              pinchActive={livePinchActive}
              faceBox={liveFaceBox}
              showFaceBrackets={true}
            />
          )}

        {/* Touch-Drag Input Surface (zero phantom floating crosshair rendered when handDetected === false) */}
        {isAccessEnabled &&
          hasPermission &&
          mode === 'PC_MOUSE' &&
          !authActive &&
          !authorityLocked && (
          <View style={StyleSheet.absoluteFill} {...touchFallbackResponder.panHandlers} />
        )}

        {/* Top-Left Badge: AIR // <ACTION> */}
        <View
          pointerEvents="none"
          style={[styles.badgePill, isShieldActive && styles.badgePillAlert]}
        >
          <View
            style={[
              styles.badgeDot,
              { backgroundColor: isShieldActive ? COLORS.alert : COLORS.accent },
            ]}
          />
          <Text
            numberOfLines={1}
            style={[styles.badgeText, isShieldActive && { color: COLORS.alert }]}
          >
            {statusBadgeText}
          </Text>
        </View>

        {/* Bottom-Left Stacked Coord Badge (sits directly above MEDIAPIPE ARMED at bottom: 10) */}
        {touchCoords && (
          <View pointerEvents="none" style={styles.touchCoordPill}>
            <Text style={[styles.badgeText, { color: COLORS.amber }]}>
              TOUCH {touchCoords.x.toFixed(2)},{touchCoords.y.toFixed(2)}
            </Text>
          </View>
        )}

        {/* Bottom-Right Camera Toggle: CAM: FRONT / BACK */}
        {isAccessEnabled && hasPermission && (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={handleSwitchFacing}
            style={styles.switchCamPill}
          >
            <Text style={styles.switchCamText}>
              {facing === 'front' ? 'CAM: FRONT' : 'CAM: BACK'}
            </Text>
          </TouchableOpacity>
        )}

        {children}
      </View>
    </View>
  );
});

export default SpatialVisor;

const styles = StyleSheet.create({
  shadowWrap: {
    width: '94%',
    height: '44%',
    alignSelf: 'center',
    position: 'relative',
  },
  hardShadow: {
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
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  visorShellAlert: {
    borderColor: COLORS.alert,
  },
  webView: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  permCard: {
    flex: 1,
    backgroundColor: COLORS.block,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 22,
    gap: 10,
  },
  permTitle: {
    color: COLORS.amber,
    fontSize: 12,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1,
  },
  permSub: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    textAlign: 'center',
    lineHeight: 15,
  },
  enableCamBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  enableCamText: {
    color: COLORS.accent,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  badgePill: {
    position: 'absolute',
    top: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(28, 32, 41, 0.9)',
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: '62%',
  },
  badgePillAlert: {
    borderColor: COLORS.alert,
  },
  badgeDot: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  badgeText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  switchCamPill: {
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
  switchCamText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  touchCoordPill: {
    position: 'absolute',
    bottom: 38,
    left: 10,
    backgroundColor: 'rgba(28, 32, 41, 0.9)',
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
});
