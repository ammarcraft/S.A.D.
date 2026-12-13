import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { COLORS } from '../constants/theme';

/**
 * Horizontal Guitar-String Acoustic Wave rendered across the screen
 * whenever Stealth Desk Double-Tap triggers TABLE_DOUBLE_TAP.
 */
export default function DeskDoubleTapWave({ triggerId }) {
  const { width } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState(0);
  const [amp, setAmp] = useState(0);

  const animRef = useRef(null);
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!triggerId) return;
    setVisible(true);
    opacity.setValue(1);

    const start = Date.now();
    const duration = 950;

    if (animRef.current) cancelAnimationFrame(animRef.current);

    const tick = () => {
      const elapsed = Date.now() - start;
      const t = Math.min(1, elapsed / duration);
      const decay = Math.pow(1 - t, 1.6);
      setAmp(22 * decay);
      setPhase(elapsed * 0.036);

      if (t < 1) {
        animRef.current = requestAnimationFrame(tick);
      } else {
        Animated.timing(opacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }).start(() => setVisible(false));
      }
    };

    animRef.current = requestAnimationFrame(tick);

    return () => {
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [triggerId, opacity]);

  if (!visible) return null;

  const w = width;
  const h = 68;
  const midY = h / 2;
  const points = [];
  const steps = 42;

  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * w;
    const normX = i / steps;
    // Standing guitar-string envelope: zero at edges, peak at center
    const envelope = Math.sin(normX * Math.PI);
    const y = midY + Math.sin(normX * Math.PI * 5 + phase) * amp * envelope;
    points.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }

  const d = points.join(' ');

  return (
    <Animated.View pointerEvents="none" style={[styles.wrap, { opacity }]}>
      <Svg width={w} height={h}>
        <Path
          d={d}
          stroke={COLORS.accent}
          strokeWidth={2.2}
          fill="none"
          strokeLinecap="round"
        />
      </Svg>
      <View style={styles.badge}>
        <Text style={styles.badgeText}>STEALTH DESK 2x TAP // PC MUTE TOGGLED</Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '38%',
    zIndex: 40,
    alignItems: 'center',
  },
  badge: {
    marginTop: -6,
    backgroundColor: 'rgba(22, 25, 30, 0.9)',
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  badgeText: {
    color: COLORS.accent,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
  },
});
