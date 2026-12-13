import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { VISOR_HTML } from '../utils/visorHtml';

/**
 * Hacktoberfest-style Modular Bento "Spatial Tactical Visor".
 * Exposes captureSnapshot(includeOverlay) via ref for real PNG biometric & avatar capture.
 */
const SpatialVisor = forwardRef(function SpatialVisor(
  {
    mode = 'GUARD',
    fps = 3,
    authActive = false,
    authHighlightIndex = false,
    voiceEnabled = false,
    sensitivity = 0.65,
    hasCameraPermission = false,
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
  const webViewRef = useRef(null);
  const padRef = useRef(null);
  const padRectRef = useRef({ w: 320, h: 240 });
  const lastTouchSentRef = useRef(0);
  const touchStartRef = useRef({ time: 0, x: 0, y: 0 });
  const puckPos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const pendingSnapResolversRef = useRef({});
  const snapCounterRef = useRef(0);

  const [touchCoords, setTouchCoords] = useState(null);
  const [webReady, setWebReady] = useState(false);

  const onMessageRef = useRef(onVisorMessage);
  onMessageRef.current = onVisorMessage;
  const onSendActionRef = useRef(onSendAction);
  onSendActionRef.current = onSendAction;

  useImperativeHandle(ref, () => ({
    captureSnapshot: (includeOverlay = false) =>
      new Promise((resolve) => {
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
      }),
  }), [webReady]);

  useEffect(() => {
    if (!webReady || !webViewRef.current) return;
    const payload = JSON.stringify({
      mode,
      fps,
      authActive,
      authHighlightIndex,
      voiceEnabled,
      sensitivity,
    });
    webViewRef.current.injectJavaScript(
      `window.setSadVisorConfig && window.setSadVisorConfig(${payload}); true;`
    );
  }, [mode, fps, authActive, authHighlightIndex, voiceEnabled, sensitivity, webReady]);

  const handleWebMessage = (event) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === 'CAMERA_READY' || msg.type === 'MEDIAPIPE_READY') {
        setWebReady(true);
      }
      if (msg.type === 'SNAPSHOT_CAPTURED' && msg.reqId) {
        const resolver = pendingSnapResolversRef.current[msg.reqId];
        if (resolver) {
          delete pendingSnapResolversRef.current[msg.reqId];
          resolver(msg.dataUrl || '');
        }
        return;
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
        onStartShouldSetPanResponder: () => mode === 'PC_MOUSE' && !authActive && !authorityLocked,
        onMoveShouldSetPanResponder: () => mode === 'PC_MOUSE' && !authActive && !authorityLocked,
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
          padRectRef.current = {
            w: e.nativeEvent.layout.width,
            h: e.nativeEvent.layout.height,
          };
        }}
        style={[
          styles.visorShell,
          isShieldActive && styles.visorShellAlert,
        ]}
      >
        {hasCameraPermission ? (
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
        ) : (
          <View style={styles.permPlaceholder}>
            <Text style={styles.permTitle}>[+] CAMERA PERMISSION REQUIRED</Text>
            <Text style={styles.permSub}>
              Grant Camera & Microphone permissions to arm MediaPipe Spatial Tracking
            </Text>
          </View>
        )}

        {/* Low-Light Touch-Drag Cursor Fallback Layer */}
        {mode === 'PC_MOUSE' && !authActive && !authorityLocked && (
          <View style={StyleSheet.absoluteFill} {...touchFallbackResponder.panHandlers}>
            {touchCoords && (
              <Animated.View
                pointerEvents="none"
                style={[styles.touchPuck, { transform: puckPos.getTranslateTransform() }]}
              />
            )}
          </View>
        )}

        {/* Top Registration + Visor Telemetry Badge */}
        <View pointerEvents="none" style={styles.topBadgeRow}>
          <View style={[styles.badgePill, isShieldActive && styles.badgePillAlert]}>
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

          {touchCoords && (
            <View style={[styles.badgePill, { borderColor: COLORS.amber }]}>
              <Text style={[styles.badgeText, { color: COLORS.amber }]}>
                TOUCH {touchCoords.x.toFixed(2)},{touchCoords.y.toFixed(2)}
              </Text>
            </View>
          )}
        </View>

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
  permPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 8,
  },
  permTitle: {
    color: COLORS.amber,
    fontSize: 12,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 1,
  },
  permSub: {
    color: COLORS.textSecondary,
    fontSize: 11,
    textAlign: 'center',
    lineHeight: 16,
  },
  topBadgeRow: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  badgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(28, 32, 41, 0.9)',
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: '78%',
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
    letterSpacing: 0.7,
  },
  touchPuck: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    marginLeft: -13,
    marginTop: -13,
    width: 26,
    height: 26,
    borderRadius: 4,
    borderWidth: 2,
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
});
