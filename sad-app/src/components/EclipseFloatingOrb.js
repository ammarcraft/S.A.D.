import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  useWindowDimensions,
  Vibration,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';

const ORB_SIZE = 60;
const EDGE_TUCK = 8;
const DIAL_SIZE = 264;
const DIAL_CENTER = DIAL_SIZE / 2;
const WEDGE_RADIUS = 94;
const POINTER_RADIUS = 72;
const DEAD_ZONE_RADIUS = 36;
const HOLD_OPEN_MS = 150;

function normalizeDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

function polarToOffset(r, degTopCW) {
  const rad = ((degTopCW - 90) * Math.PI) / 180;
  return {
    x: r * Math.cos(rad),
    y: r * Math.sin(rad),
  };
}

function getSectorsForSide(side) {
  if (side === 'left') {
    return [
      { id: 'MOUSE', label: 'MOUSE', angle: 36, tilt: '-22deg' },
      { id: 'PROFILE', label: 'PROFILE', angle: 90, tilt: '0deg' },
      { id: 'ALERT', label: 'ALERT', angle: 144, tilt: '22deg' },
    ];
  }
  return [
    { id: 'MOUSE', label: 'MOUSE', angle: 324, tilt: '22deg' },
    { id: 'PROFILE', label: 'PROFILE', angle: 270, tilt: '0deg' },
    { id: 'ALERT', label: 'ALERT', angle: 216, tilt: '-22deg' },
  ];
}

function resolveSectorFromAngle(deg, side) {
  const d = normalizeDeg(deg);
  if (side === 'left') {
    if (d >= 340 || d < 63) return 'MOUSE';
    if (d >= 63 && d < 117) return 'PROFILE';
    if (d >= 117 && d <= 205) return 'ALERT';
    return null;
  }
  if (d >= 297 || d < 20) return 'MOUSE';
  if (d >= 243 && d < 297) return 'PROFILE';
  if (d >= 155 && d < 243) return 'ALERT';
  return null;
}

/**
 * Pure React Native "Eclipse Floating Bubble" with Ben 10 Omniverse-style
 * semi-circular radial dial and Hold-Slide-Release selector mechanics.
 * Built strictly with View, Animated, PanResponder, Text, and Vibration.
 */
function EclipseFloatingOrb({
  hasAlert = false,
  alertId = null,
  privacyLocked = false,
  onSelectMouse,
  onSelectProfile,
  onSelectAlert,
}) {
  const { width, height } = useWindowDimensions();

  const initialX = Math.max(EDGE_TUCK, width - ORB_SIZE - EDGE_TUCK);
  const initialY = Math.round(height * 0.44);

  const orbPos = useRef(new Animated.ValueXY({ x: initialX, y: initialY })).current;
  const currentPosRef = useRef({ x: initialX, y: initialY });
  const dragOriginRef = useRef({ x: initialX, y: initialY });

  const [snappedSide, setSnappedSide] = useState('right');
  const snappedSideRef = useRef('right');
  snappedSideRef.current = snappedSide;

  const [ringOpen, setRingOpen] = useState(false);
  const ringOpenRef = useRef(false);
  ringOpenRef.current = ringOpen;

  const [activeSector, setActiveSector] = useState(null);
  const activeSectorRef = useRef(null);

  const [pointerAngle, setPointerAngle] = useState(null);
  const [orbCenter, setOrbCenter] = useState({
    x: initialX + ORB_SIZE / 2,
    y: initialY + ORB_SIZE / 2,
  });

  // Native-driver animations for transforms/opacity; JS-driver for borderColor/backgroundColor
  const ringAnim = useRef(new Animated.Value(0)).current;
  const colorAnim = useRef(new Animated.Value(hasAlert ? 1 : 0)).current;
  const pulseAnim = useRef(new Animated.Value(0)).current;

  const holdTimerRef = useRef(null);
  const isRadialGestureRef = useRef(false);
  const isDraggingOrbRef = useRef(false);
  const grantInfoRef = useRef({ pageX: 0, pageY: 0, time: 0 });
  const lastAlertIdRef = useRef(null);

  const onMouseRef = useRef(onSelectMouse);
  onMouseRef.current = onSelectMouse;
  const onProfileRef = useRef(onSelectProfile);
  onProfileRef.current = onSelectProfile;
  const onAlertRef = useRef(onSelectAlert);
  onAlertRef.current = onSelectAlert;

  useEffect(() => {
    const x =
      snappedSideRef.current === 'left'
        ? EDGE_TUCK
        : Math.max(EDGE_TUCK, width - ORB_SIZE - EDGE_TUCK);
    const y = Math.max(64, Math.min(height - ORB_SIZE - 56, currentPosRef.current.y));
    currentPosRef.current = { x, y };
    orbPos.setValue({ x, y });
    setOrbCenter({ x: x + ORB_SIZE / 2, y: y + ORB_SIZE / 2 });
  }, [width, height, orbPos]);

  useEffect(() => {
    Animated.timing(colorAnim, {
      toValue: hasAlert ? 1 : 0,
      duration: 260,
      useNativeDriver: false,
    }).start();

    let pulseLoop = null;
    if (hasAlert) {
      if (alertId && alertId !== lastAlertIdRef.current) {
        lastAlertIdRef.current = alertId;
        try {
          Vibration.vibrate([0, 45]);
        } catch (_e) {}
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      pulseAnim.setValue(0);
      pulseLoop = Animated.loop(
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1300,
          useNativeDriver: true,
        })
      );
      pulseLoop.start();
    } else {
      pulseAnim.setValue(0);
    }

    return () => {
      if (pulseLoop) pulseLoop.stop();
    };
  }, [hasAlert, alertId, colorAnim, pulseAnim]);

  const openRadialRing = useCallback(() => {
    setOrbCenter({
      x: currentPosRef.current.x + ORB_SIZE / 2,
      y: currentPosRef.current.y + ORB_SIZE / 2,
    });
    setRingOpen(true);
    setActiveSector(null);
    activeSectorRef.current = null;
    setPointerAngle(null);
    ringAnim.setValue(0);
    Animated.spring(ringAnim, {
      toValue: 1,
      tension: 145,
      friction: 11,
      useNativeDriver: true,
    }).start();
  }, [ringAnim]);

  const closeRadialRing = useCallback(() => {
    setActiveSector(null);
    activeSectorRef.current = null;
    setPointerAngle(null);
    Animated.timing(ringAnim, {
      toValue: 0,
      duration: 160,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setRingOpen(false);
    });
  }, [ringAnim]);

  const executeSectorAction = useCallback((sector) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (sector === 'MOUSE' && onMouseRef.current) {
      onMouseRef.current();
    } else if (sector === 'PROFILE' && onProfileRef.current) {
      onProfileRef.current();
    } else if (sector === 'ALERT' && onAlertRef.current) {
      onAlertRef.current();
    }
  }, []);

  const updatePointerFromTouch = useCallback((pageX, pageY) => {
    const cx = currentPosRef.current.x + ORB_SIZE / 2;
    const cy = currentPosRef.current.y + ORB_SIZE / 2;
    const dx = pageX - cx;
    const dy = pageY - cy;
    const dist = Math.hypot(dx, dy);

    if (dist <= DEAD_ZONE_RADIUS) {
      setPointerAngle(null);
      if (activeSectorRef.current !== null) {
        activeSectorRef.current = null;
        setActiveSector(null);
      }
      return;
    }

    const deg = normalizeDeg((Math.atan2(dy, dx) * 180) / Math.PI + 90);
    setPointerAngle(deg);
    const nextSector = resolveSectorFromAngle(deg, snappedSideRef.current);
    if (nextSector !== activeSectorRef.current) {
      activeSectorRef.current = nextSector;
      setActiveSector(nextSector);
      if (nextSector) {
        Haptics.selectionAsync().catch(() => {});
      }
    }
  }, []);

  const snapToNearestEdge = useCallback(
    (x, y) => {
      const centerX = x + ORB_SIZE / 2;
      const side = centerX < width / 2 ? 'left' : 'right';
      const targetX =
        side === 'left'
          ? EDGE_TUCK
          : Math.max(EDGE_TUCK, width - ORB_SIZE - EDGE_TUCK);
      const targetY = Math.max(64, Math.min(height - ORB_SIZE - 56, y));

      currentPosRef.current = { x: targetX, y: targetY };
      setSnappedSide(side);
      setOrbCenter({ x: targetX + ORB_SIZE / 2, y: targetY + ORB_SIZE / 2 });

      Animated.spring(orbPos, {
        toValue: { x: targetX, y: targetY },
        tension: 120,
        friction: 13,
        useNativeDriver: true,
      }).start();
    },
    [width, height, orbPos]
  );

  const orbPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (evt) => {
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
          const { pageX, pageY } = evt.nativeEvent;
          grantInfoRef.current = { pageX, pageY, time: Date.now() };
          dragOriginRef.current = { ...currentPosRef.current };
          isDraggingOrbRef.current = false;

          if (ringOpenRef.current) {
            isRadialGestureRef.current = true;
            updatePointerFromTouch(pageX, pageY);
          } else {
            isRadialGestureRef.current = false;
            holdTimerRef.current = setTimeout(() => {
              if (!isDraggingOrbRef.current) {
                isRadialGestureRef.current = true;
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                openRadialRing();
              }
            }, HOLD_OPEN_MS);
          }
        },
        onPanResponderMove: (evt, gs) => {
          const { pageX, pageY } = evt.nativeEvent;
          const moveDist = Math.hypot(gs.dx, gs.dy);

          if (isRadialGestureRef.current) {
            updatePointerFromTouch(pageX, pageY);
            return;
          }

          if (moveDist > 9) {
            if (holdTimerRef.current) {
              clearTimeout(holdTimerRef.current);
              holdTimerRef.current = null;
            }
            isDraggingOrbRef.current = true;
            const nextX = Math.max(
              0,
              Math.min(width - ORB_SIZE, dragOriginRef.current.x + gs.dx)
            );
            const nextY = Math.max(
              58,
              Math.min(height - ORB_SIZE - 48, dragOriginRef.current.y + gs.dy)
            );
            currentPosRef.current = { x: nextX, y: nextY };
            orbPos.setValue({ x: nextX, y: nextY });
          }
        },
        onPanResponderRelease: (_evt, gs) => {
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }

          if (isRadialGestureRef.current) {
            const chosen = activeSectorRef.current;
            if (chosen) {
              executeSectorAction(chosen);
            }
            closeRadialRing();
            isRadialGestureRef.current = false;
            return;
          }

          if (isDraggingOrbRef.current) {
            isDraggingOrbRef.current = false;
            snapToNearestEdge(currentPosRef.current.x, currentPosRef.current.y);
            return;
          }

          // Quick tap opens dial without triggering any sector
          Haptics.selectionAsync().catch(() => {});
          openRadialRing();
        },
        onPanResponderTerminate: () => {
          if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
          if (isDraggingOrbRef.current) {
            isDraggingOrbRef.current = false;
            snapToNearestEdge(currentPosRef.current.x, currentPosRef.current.y);
          }
          if (isRadialGestureRef.current) {
            isRadialGestureRef.current = false;
            closeRadialRing();
          }
        },
      }),
    [
      width,
      height,
      orbPos,
      openRadialRing,
      closeRadialRing,
      updatePointerFromTouch,
      executeSectorAction,
      snapToNearestEdge,
    ]
  );

  // Backdrop responder while dial is open: sliding triggers on unhold, direct taps only close
  const ringBackdropResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => ringOpenRef.current,
        onMoveShouldSetPanResponder: () => ringOpenRef.current,
        onPanResponderGrant: (evt) => {
          const { pageX, pageY } = evt.nativeEvent;
          updatePointerFromTouch(pageX, pageY);
        },
        onPanResponderMove: (evt) => {
          const { pageX, pageY } = evt.nativeEvent;
          updatePointerFromTouch(pageX, pageY);
        },
        onPanResponderRelease: (_evt, gs) => {
          const moved = Math.hypot(gs.dx, gs.dy);
          const chosen = activeSectorRef.current;
          // Strictly NO direct tap trigger on wedges: must slide to select & unhold
          if (chosen && moved > 12) {
            executeSectorAction(chosen);
          }
          closeRadialRing();
        },
      }),
    [updatePointerFromTouch, executeSectorAction, closeRadialRing]
  );

  const sectors = useMemo(() => getSectorsForSide(snappedSide), [snappedSide]);

  const orbBorderColor = colorAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#FFFFFF', '#FF6D00'],
  });
  const haloBg = colorAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(255, 255, 255, 0.28)', 'rgba(255, 109, 0, 0.45)'],
  });

  const pulseScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.85],
  });
  const pulseOpacity = pulseAnim.interpolate({
    inputRange: [0, 0.7, 1],
    outputRange: [0.85, 0.28, 0],
  });

  const ringScale = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.24, 1],
  });
  const ringRotate = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [snappedSide === 'right' ? '-36deg' : '36deg', '0deg'],
  });

  const pointerOffset =
    pointerAngle !== null ? polarToOffset(POINTER_RADIUS, pointerAngle) : null;
  const pointerAccent =
    activeSector === 'ALERT'
      ? '#FF6D00'
      : activeSector
      ? COLORS.accent
      : '#E6E8EC';

  return (
    <View pointerEvents="box-none" style={styles.rootLayer}>
      {/* Omniverse Semi-Circular Dial Overlay */}
      {ringOpen && (
        <View style={styles.backdrop} {...ringBackdropResponder.panHandlers}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.dialContainer,
              {
                left: orbCenter.x - DIAL_CENTER,
                top: orbCenter.y - DIAL_CENTER,
                opacity: ringAnim,
                transform: [{ scale: ringScale }, { rotate: ringRotate }],
              },
            ]}
          >
            {/* Semi-circular inward dial track shell */}
            <View
              style={[
                styles.semiTrackClip,
                snappedSide === 'right'
                  ? { left: 0, alignItems: 'flex-start' }
                  : { left: DIAL_CENTER, alignItems: 'flex-end' },
              ]}
            >
              <View
                style={[
                  styles.semiTrackCircle,
                  snappedSide === 'right' ? { left: 10 } : { right: 10 },
                ]}
              />
            </View>

            {/* Center Dead-Zone Indicator */}
            <View style={styles.deadZoneRing} />

            {/* Subtle DAEMON Brand Badge when Omniverse Radial Dial Opens */}
            <View
              pointerEvents="none"
              style={[
                styles.daemonBadge,
                snappedSide === 'right' ? { right: 54 } : { left: 54 },
                {
                  borderColor: hasAlert
                    ? '#FF6D00'
                    : privacyLocked
                    ? COLORS.alert
                    : COLORS.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.daemonBadgeText,
                  {
                    color: hasAlert
                      ? '#FF6D00'
                      : privacyLocked
                      ? COLORS.alert
                      : '#FFFFFF',
                  },
                ]}
              >
                {hasAlert
                  ? 'DAEMON // ALERT'
                  : privacyLocked
                  ? 'DAEMON // LOCKED'
                  : 'DAEMON // STANDBY'}
              </Text>
            </View>

            {/* Radial Pointer Arrow + Glowing Selector Dot */}
            {pointerAngle !== null && pointerOffset && (
              <>
                <View
                  style={[
                    styles.pointerArmPivot,
                    {
                      transform: [{ rotate: `${pointerAngle - 90}deg` }],
                    },
                  ]}
                >
                  <View style={styles.pointerHalfRight}>
                    <View style={[styles.pointerStem, { backgroundColor: pointerAccent }]} />
                    <View style={[styles.pointerTip, { borderLeftColor: pointerAccent }]} />
                  </View>
                </View>

                <View
                  style={[
                    styles.selectorHalo,
                    {
                      left: DIAL_CENTER + pointerOffset.x - 11,
                      top: DIAL_CENTER + pointerOffset.y - 11,
                      backgroundColor:
                        activeSector === 'ALERT'
                          ? 'rgba(255, 109, 0, 0.34)'
                          : 'rgba(77, 182, 172, 0.34)',
                    },
                  ]}
                />
                <View
                  style={[
                    styles.selectorDot,
                    {
                      left: DIAL_CENTER + pointerOffset.x - 6,
                      top: DIAL_CENTER + pointerOffset.y - 6,
                      backgroundColor: pointerAccent,
                    },
                  ]}
                />
              </>
            )}

            {/* 3 Non-Tappable Bento Radial Wedges: MOUSE, PROFILE, ALERT */}
            {sectors.map((sec) => {
              const offset = polarToOffset(WEDGE_RADIUS, sec.angle);
              const isActive = activeSector === sec.id;
              const isAlertWedge = sec.id === 'ALERT';
              const activeBorder = isAlertWedge ? '#FF6D00' : COLORS.accent;
              const activeBg = isAlertWedge
                ? 'rgba(255, 109, 0, 0.28)'
                : 'rgba(77, 182, 172, 0.25)';

              return (
                <View
                  key={sec.id}
                  pointerEvents="none"
                  style={[
                    styles.wedgeCard,
                    {
                      left: DIAL_CENTER + offset.x - 36,
                      top: DIAL_CENTER + offset.y - 17,
                      transform: [{ rotate: sec.tilt }],
                      borderColor: isActive
                        ? activeBorder
                        : isAlertWedge && hasAlert
                        ? '#F4A261'
                        : COLORS.border,
                      backgroundColor: isActive ? activeBg : COLORS.block,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.wedgeText,
                      {
                        color: isActive
                          ? isAlertWedge
                            ? '#FF6D00'
                            : COLORS.accent
                          : isAlertWedge && hasAlert
                          ? '#F4A261'
                          : COLORS.textPrimary,
                      },
                    ]}
                  >
                    {sec.label}
                  </Text>
                </View>
              );
            })}
          </Animated.View>
        </View>
      )}

      {/* Movable 60x60 Eclipse Floating Orb */}
      <Animated.View
        style={[
          styles.orbWrapper,
          {
            transform: orbPos.getTranslateTransform(),
          },
        ]}
        {...orbPanResponder.panHandlers}
      >
        {hasAlert && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.pulseWave,
              {
                opacity: pulseOpacity,
                transform: [{ scale: pulseScale }],
              },
            ]}
          />
        )}

        <Animated.View
          pointerEvents="none"
          style={[styles.coronaHalo, { backgroundColor: haloBg }]}
        />

        <Animated.View
          style={[
            styles.orbCore,
            {
              borderColor: orbBorderColor,
              shadowColor: hasAlert ? '#FF6D00' : '#FFFFFF',
            },
          ]}
        >
          <View
            style={[
              styles.innerPip,
              {
                backgroundColor: hasAlert ? '#FF6D00' : '#FFFFFF',
                opacity: hasAlert ? 0.95 : 0.45,
              },
            ]}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const MemoizedEclipseFloatingOrb = React.memo(EclipseFloatingOrb);
export default MemoizedEclipseFloatingOrb;

const styles = StyleSheet.create({
  rootLayer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(11, 13, 17, 0.34)',
  },
  dialContainer: {
    position: 'absolute',
    width: DIAL_SIZE,
    height: DIAL_SIZE,
  },
  semiTrackClip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: DIAL_CENTER,
    overflow: 'hidden',
  },
  semiTrackCircle: {
    position: 'absolute',
    top: 10,
    width: DIAL_SIZE - 20,
    height: DIAL_SIZE - 20,
    borderRadius: (DIAL_SIZE - 20) / 2,
    backgroundColor: 'rgba(19, 22, 28, 0.88)',
    borderWidth: 2,
    borderColor: COLORS.border,
  },
  deadZoneRing: {
    position: 'absolute',
    left: DIAL_CENTER - DEAD_ZONE_RADIUS,
    top: DIAL_CENTER - DEAD_ZONE_RADIUS,
    width: DEAD_ZONE_RADIUS * 2,
    height: DEAD_ZONE_RADIUS * 2,
    borderRadius: DEAD_ZONE_RADIUS,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: COLORS.border,
    backgroundColor: 'rgba(19, 22, 28, 0.55)',
  },
  daemonBadge: {
    position: 'absolute',
    top: -18,
    backgroundColor: 'rgba(19, 22, 28, 0.94)',
    borderWidth: 1.5,
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  daemonBadgeText: {
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.9,
  },
  pointerArmPivot: {
    position: 'absolute',
    left: DIAL_CENTER - POINTER_RADIUS,
    top: DIAL_CENTER - 6,
    width: POINTER_RADIUS * 2,
    height: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  pointerHalfRight: {
    marginLeft: POINTER_RADIUS,
    width: POINTER_RADIUS,
    height: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  pointerStem: {
    flex: 1,
    height: 2.5,
    borderRadius: 2,
  },
  pointerTip: {
    width: 0,
    height: 0,
    borderTopWidth: 5,
    borderBottomWidth: 5,
    borderLeftWidth: 9,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
  },
  selectorHalo: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
  },
  selectorDot: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#13161C',
  },
  wedgeCard: {
    position: 'absolute',
    width: 72,
    height: 34,
    borderRadius: 8,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0B0D11',
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  wedgeText: {
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  orbWrapper: {
    position: 'absolute',
    width: ORB_SIZE,
    height: ORB_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseWave: {
    position: 'absolute',
    width: ORB_SIZE + 10,
    height: ORB_SIZE + 10,
    borderRadius: (ORB_SIZE + 10) / 2,
    borderWidth: 2.5,
    borderColor: '#FF6D00',
  },
  coronaHalo: {
    position: 'absolute',
    width: ORB_SIZE + 14,
    height: ORB_SIZE + 14,
    borderRadius: (ORB_SIZE + 14) / 2,
  },
  orbCore: {
    width: ORB_SIZE,
    height: ORB_SIZE,
    borderRadius: ORB_SIZE / 2,
    backgroundColor: '#050608',
    borderWidth: 3.5,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 8,
    elevation: 10,
  },
  innerPip: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
