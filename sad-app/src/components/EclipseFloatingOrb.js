import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Svg, { Circle, G, Line, Path, Polygon } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';

const ORB_SIZE = 58;
const EDGE_TUCK = 10;
const RING_SIZE = 240;
const RING_CENTER = RING_SIZE / 2;
const R_INNER = 44;
const R_OUTER = 112;
const R_TRACK = 82;
const DEAD_ZONE_RADIUS = 36;

function normalizeDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

function polarToXY(cx, cy, r, degTopCW) {
  const rad = ((degTopCW - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function buildWedgePath(cx, cy, rInner, rOuter, startDeg, endDeg) {
  const p1 = polarToXY(cx, cy, rOuter, startDeg);
  const p2 = polarToXY(cx, cy, rOuter, endDeg);
  const p3 = polarToXY(cx, cy, rInner, endDeg);
  const p4 = polarToXY(cx, cy, rInner, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function getSectorsForSide(side) {
  if (side === 'left') {
    return [
      { id: 'MOUSE', label: 'MOUSE', start: 0, end: 60, mid: 30 },
      { id: 'PROFILE', label: 'PROFILE', start: 60, end: 120, mid: 90 },
      { id: 'ALERT', label: 'ALERT', start: 120, end: 180, mid: 150 },
    ];
  }
  return [
    { id: 'MOUSE', label: 'MOUSE', start: 300, end: 360, mid: 330 },
    { id: 'PROFILE', label: 'PROFILE', start: 240, end: 300, mid: 270 },
    { id: 'ALERT', label: 'ALERT', start: 180, end: 240, mid: 210 },
  ];
}

function resolveSectorFromAngle(deg, side) {
  const d = normalizeDeg(deg);
  if (side === 'left') {
    if (d >= 340 || d < 60) return 'MOUSE';
    if (d >= 60 && d < 120) return 'PROFILE';
    if (d >= 120 && d <= 205) return 'ALERT';
    return null;
  }
  if (d >= 300 || d < 20) return 'MOUSE';
  if (d >= 240 && d < 300) return 'PROFILE';
  if (d >= 155 && d < 240) return 'ALERT';
  return null;
}

/**
 * Interactive "Eclipse Floating Bubble" with Ben 10 Omniverse-style segmented radial ring
 * and Hold-Slide-Release selector mechanics.
 * Rendered at root level of App.js above all screens.
 */
export default function EclipseFloatingOrb({
  hasAlert = false,
  alertId = null,
  onSelectMouse,
  onSelectProfile,
  onSelectAlert,
}) {
  const { width, height } = useWindowDimensions();

  const initialX = Math.max(EDGE_TUCK, width - ORB_SIZE - EDGE_TUCK);
  const initialY = Math.round(height * 0.42);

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

  // Separate Animated values for native transforms vs color interpolation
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

  // Keep position clamped on screen dimension changes
  useEffect(() => {
    const x =
      snappedSideRef.current === 'left'
        ? EDGE_TUCK
        : Math.max(EDGE_TUCK, width - ORB_SIZE - EDGE_TUCK);
    const y = Math.max(64, Math.min(height - ORB_SIZE - 54, currentPosRef.current.y));
    currentPosRef.current = { x, y };
    orbPos.setValue({ x, y });
    setOrbCenter({ x: x + ORB_SIZE / 2, y: y + ORB_SIZE / 2 });
  }, [width, height, orbPos]);

  // Animate Lunar White <-> Solar-Orange Flare & Pulse Wave on alerts
  useEffect(() => {
    Animated.timing(colorAnim, {
      toValue: hasAlert ? 1 : 0,
      duration: 280,
      useNativeDriver: false,
    }).start();

    let pulseLoop = null;
    if (hasAlert) {
      if (alertId && alertId !== lastAlertIdRef.current) {
        lastAlertIdRef.current = alertId;
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      pulseAnim.setValue(0);
      pulseLoop = Animated.loop(
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1350,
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
      duration: 170,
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
      const targetY = Math.max(64, Math.min(height - ORB_SIZE - 54, y));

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
            // Ring already open from tap -> pressing & sliding tracks pointer directly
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
            }, 180);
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
            const elapsed = Date.now() - grantInfoRef.current.time;
            const moved = Math.hypot(gs.dx, gs.dy);

            // If user had opened ring by tap and tapped center orb again without sliding -> close
            if (chosen) {
              executeSectorAction(chosen);
              closeRadialRing();
            } else if (elapsed < 220 && moved < 10) {
              closeRadialRing();
            } else {
              // Released inside neutral center dead-zone -> cancel without triggering
              closeRadialRing();
            }
            isRadialGestureRef.current = false;
            return;
          }

          if (isDraggingOrbRef.current) {
            isDraggingOrbRef.current = false;
            snapToNearestEdge(currentPosRef.current.x, currentPosRef.current.y);
            return;
          }

          // Quick tap (< 180ms) on idle Eclipse orb opens the Omniverse radial ring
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

  // Separate PanResponder on backdrop while ring is open so user can also slide anywhere or tap outside to close
  const ringBackdropResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => ringOpenRef.current,
        onMoveShouldSetPanResponder: () => ringOpenRef.current,
        onPanResponderGrant: (evt) => {
          const { pageX, pageY } = evt.nativeEvent;
          grantInfoRef.current = { pageX, pageY, time: Date.now() };
          updatePointerFromTouch(pageX, pageY);
        },
        onPanResponderMove: (evt) => {
          const { pageX, pageY } = evt.nativeEvent;
          updatePointerFromTouch(pageX, pageY);
        },
        onPanResponderRelease: (_evt, gs) => {
          const moved = Math.hypot(gs.dx, gs.dy);
          const chosen = activeSectorRef.current;
          // Strictly NO direct tap trigger on wedges: only execute if user slid into a wedge
          if (chosen && moved > 12) {
            executeSectorAction(chosen);
            closeRadialRing();
          } else if (moved <= 12) {
            closeRadialRing();
          } else {
            closeRadialRing();
          }
        },
      }),
    [updatePointerFromTouch, executeSectorAction, closeRadialRing]
  );

  const sectors = useMemo(() => getSectorsForSide(snappedSide), [snappedSide]);

  const orbBorderColor = colorAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#FFFFFF', '#FF6D00'],
  });
  const coronaBg = colorAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(255, 255, 255, 0.24)', 'rgba(255, 109, 0, 0.44)'],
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
    outputRange: [0.22, 1],
  });
  const ringRotate = ringAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [snappedSide === 'right' ? '-38deg' : '38deg', '0deg'],
  });

  const pointerDotPos =
    pointerAngle !== null
      ? polarToXY(RING_CENTER, RING_CENTER, R_TRACK, pointerAngle)
      : null;
  const arrowTipPos =
    pointerAngle !== null
      ? polarToXY(RING_CENTER, RING_CENTER, R_TRACK - 10, pointerAngle)
      : null;
  const arrowLeftPos =
    pointerAngle !== null
      ? polarToXY(RING_CENTER, RING_CENTER, R_TRACK - 20, pointerAngle - 7)
      : null;
  const arrowRightPos =
    pointerAngle !== null
      ? polarToXY(RING_CENTER, RING_CENTER, R_TRACK - 20, pointerAngle + 7)
      : null;

  const pointerAccent =
    activeSector === 'ALERT'
      ? '#FF6D00'
      : activeSector
      ? COLORS.accent
      : '#E6E8EC';

  return (
    <View pointerEvents="box-none" style={styles.rootLayer}>
      {/* Omniverse Segmented Radial Ring Backdrop & Housing */}
      {ringOpen && (
        <View style={styles.backdrop} {...ringBackdropResponder.panHandlers}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.ringContainer,
              {
                left: orbCenter.x - RING_CENTER,
                top: orbCenter.y - RING_CENTER,
                opacity: ringAnim,
                transform: [{ scale: ringScale }, { rotate: ringRotate }],
              },
            ]}
          >
            <Svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
              {/* Neutral Center Dead-Zone Ring */}
              <Circle
                cx={RING_CENTER}
                cy={RING_CENTER}
                r={DEAD_ZONE_RADIUS}
                fill="rgba(19, 22, 28, 0.68)"
                stroke={COLORS.border}
                strokeWidth={1.5}
                strokeDasharray="4 4"
              />

              {/* 3 Segmented Omniverse Wedges */}
              <G>
                {sectors.map((sec) => {
                  const isTargeted = activeSector === sec.id;
                  const isAlertWedge = sec.id === 'ALERT';
                  const activeStroke = isAlertWedge ? '#FF6D00' : COLORS.accent;
                  const activeFill = isAlertWedge
                    ? 'rgba(255, 109, 0, 0.28)'
                    : 'rgba(77, 182, 172, 0.26)';
                  const passiveStroke =
                    isAlertWedge && hasAlert ? '#F4A261' : COLORS.border;
                  const pathD = buildWedgePath(
                    RING_CENTER,
                    RING_CENTER,
                    R_INNER,
                    R_OUTER,
                    sec.start + 2,
                    sec.end - 2
                  );

                  return (
                    <Path
                      key={sec.id}
                      d={pathD}
                      fill={isTargeted ? activeFill : '#13161C'}
                      stroke={isTargeted ? activeStroke : passiveStroke}
                      strokeWidth={isTargeted ? 2.5 : 2}
                    />
                  );
                })}
              </G>

              {/* Radial Pointer Arrow + Glowing Selector Dot */}
              {pointerDotPos && arrowTipPos && arrowLeftPos && arrowRightPos && (
                <G>
                  <Line
                    x1={RING_CENTER}
                    y1={RING_CENTER}
                    x2={arrowTipPos.x}
                    y2={arrowTipPos.y}
                    stroke={pointerAccent}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                  />
                  <Polygon
                    points={`${arrowTipPos.x},${arrowTipPos.y} ${arrowLeftPos.x},${arrowLeftPos.y} ${arrowRightPos.x},${arrowRightPos.y}`}
                    fill={pointerAccent}
                  />
                  <Circle
                    cx={pointerDotPos.x}
                    cy={pointerDotPos.y}
                    r={10}
                    fill={
                      activeSector === 'ALERT'
                        ? 'rgba(255, 109, 0, 0.28)'
                        : 'rgba(77, 182, 172, 0.28)'
                    }
                  />
                  <Circle
                    cx={pointerDotPos.x}
                    cy={pointerDotPos.y}
                    r={5.5}
                    fill={pointerAccent}
                    stroke="#13161C"
                    strokeWidth={1.5}
                  />
                </G>
              )}
            </Svg>

            {/* Non-interactive Sector Labels positioned cleanly inside each wedge */}
            {sectors.map((sec) => {
              const isTargeted = activeSector === sec.id;
              const isAlertWedge = sec.id === 'ALERT';
              const labelPos = polarToXY(
                RING_CENTER,
                RING_CENTER,
                (R_INNER + R_OUTER) / 2,
                sec.mid
              );
              const textColor = isTargeted
                ? isAlertWedge
                  ? '#FF6D00'
                  : '#E6E8EC'
                : isAlertWedge && hasAlert
                ? '#F4A261'
                : COLORS.textSecondary;

              return (
                <View
                  key={sec.id}
                  pointerEvents="none"
                  style={[
                    styles.wedgeLabelBox,
                    {
                      left: labelPos.x - 30,
                      top: labelPos.y - 10,
                    },
                  ]}
                >
                  <Text style={[styles.wedgeLabel, { color: textColor }]}>
                    {sec.label}
                  </Text>
                </View>
              );
            })}
          </Animated.View>
        </View>
      )}

      {/* Movable 58x58 Eclipse Floating Orb */}
      <Animated.View
        style={[
          styles.orbWrapper,
          {
            transform: orbPos.getTranslateTransform(),
          },
        ]}
        {...orbPanResponder.panHandlers}
      >
        {/* Expanding Solar-Orange Pulse Wave on Alert */}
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

        {/* Soft Corona Halo */}
        <Animated.View
          pointerEvents="none"
          style={[styles.coronaHalo, { backgroundColor: coronaBg }]}
        />

        {/* Pitch-Black Core + Crisp 3px Ring */}
        <Animated.View
          style={[
            styles.orbCore,
            {
              borderColor: orbBorderColor,
            },
          ]}
        >
          <View
            style={[
              styles.innerPip,
              {
                backgroundColor: hasAlert ? '#FF6D00' : '#FFFFFF',
                opacity: hasAlert ? 0.9 : 0.35,
              },
            ]}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  rootLayer: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 90,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(11, 13, 17, 0.32)',
  },
  ringContainer: {
    position: 'absolute',
    width: RING_SIZE,
    height: RING_SIZE,
  },
  wedgeLabelBox: {
    position: 'absolute',
    width: 60,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wedgeLabel: {
    fontSize: 9.5,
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
    width: ORB_SIZE + 8,
    height: ORB_SIZE + 8,
    borderRadius: (ORB_SIZE + 8) / 2,
    borderWidth: 2,
    borderColor: '#FF6D00',
  },
  coronaHalo: {
    position: 'absolute',
    width: ORB_SIZE + 12,
    height: ORB_SIZE + 12,
    borderRadius: (ORB_SIZE + 12) / 2,
  },
  orbCore: {
    width: ORB_SIZE,
    height: ORB_SIZE,
    borderRadius: ORB_SIZE / 2,
    backgroundColor: '#050608',
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  innerPip: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
