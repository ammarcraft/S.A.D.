import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { BlurView } from 'expo-blur';
import Svg, { Circle, Line } from 'react-native-svg';
import { COLORS } from '../constants/theme';

/**
 * Frosted mechanical privacy shutter (BlurView over #16191E) with sweeping
 * scanner line and "PRIVACY SHIELD ACTIVE // DISPLAY FROZEN" warning.
 */
export default function PrivacyShutterOverlay({
  visible,
  reason,
  blurTargetRef,
  onClear,
}) {
  const { height } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);

  const slideY = useRef(new Animated.Value(visible ? 0 : -height)).current;
  const scanY = useRef(new Animated.Value(0)).current;
  const scanLoopRef = useRef(null);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.spring(slideY, {
        toValue: 0,
        tension: 65,
        friction: 11,
        useNativeDriver: true,
      }).start();

      scanY.setValue(0);
      scanLoopRef.current = Animated.loop(
        Animated.sequence([
          Animated.timing(scanY, {
            toValue: 1,
            duration: 1800,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(scanY, {
            toValue: 0,
            duration: 1800,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ])
      );
      scanLoopRef.current.start();
    } else {
      if (scanLoopRef.current) {
        scanLoopRef.current.stop();
        scanLoopRef.current = null;
      }
      Animated.timing(slideY, {
        toValue: -height - 40,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [visible, height, slideY, scanY]);

  if (!mounted) return null;

  const scanTranslateY = scanY.interpolate({
    inputRange: [0, 1],
    outputRange: [60, Math.max(220, height - 120)],
  });

  return (
    <Animated.View
      style={[
        styles.overlayRoot,
        { transform: [{ translateY: slideY }] },
      ]}
    >
      <BlurView
        tint="dark"
        intensity={72}
        blurTarget={blurTargetRef}
        blurMethod={Platform.OS === 'android' ? 'dimezisBlurViewSdk31Plus' : 'none'}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.slateVeil} />

      {/* Horizontal Sweeping Scanner Line */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.scanLineWrap,
          { transform: [{ translateY: scanTranslateY }] },
        ]}
      >
        <View style={styles.scanLineGlow} />
        <View style={styles.scanLineCore} />
      </Animated.View>

      {/* Mechanical Shutter Center Emblem */}
      <View style={styles.centerCard}>
        <Svg width={78} height={78} viewBox="0 0 78 78">
          <Circle
            cx={39}
            cy={39}
            r={34}
            fill="none"
            stroke={COLORS.alert}
            strokeWidth={1.5}
            strokeDasharray="6 4"
          />
          <Circle
            cx={39}
            cy={39}
            r={22}
            fill={COLORS.alertSoft}
            stroke={COLORS.alert}
            strokeWidth={1.2}
          />
          <Line x1={27} y1={27} x2={51} y2={51} stroke={COLORS.alert} strokeWidth={2} />
          <Line x1={51} y1={27} x2={27} y2={51} stroke={COLORS.alert} strokeWidth={2} />
        </Svg>

        <View style={styles.reasonPill}>
          <Text style={styles.reasonText}>
            {reason === 'PEEK'
              ? 'BREACH // 2ND FACE DETECTED'
              : 'AWAY LOCK // USER ABSENT'}
          </Text>
        </View>

        <Text style={styles.warningTitle}>
          PRIVACY SHIELD ACTIVE // DISPLAY FROZEN
        </Text>
        <Text style={styles.warningSub}>
          Sensitive HUD masked via optical presence cascade
        </Text>

        <TouchableOpacity
          activeOpacity={0.8}
          onPress={onClear}
          style={styles.unlockBtn}
        >
          <Text style={styles.unlockText}>DISENGAGE SHUTTER</Text>
        </TouchableOpacity>
      </View>

      {/* Bottom mechanical shutter lip */}
      <View style={styles.shutterLip}>
        <View style={styles.lipGroove} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  slateVeil: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(19, 22, 28, 0.82)',
  },
  scanLineWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 16,
    justifyContent: 'center',
  },
  scanLineGlow: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 12,
    backgroundColor: 'rgba(229, 115, 115, 0.16)',
  },
  scanLineCore: {
    height: 2,
    backgroundColor: COLORS.alert,
  },
  centerCard: {
    width: '88%',
    alignItems: 'center',
    paddingVertical: 24,
    paddingHorizontal: 20,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.alert,
    borderRadius: 8,
    gap: 12,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 5, height: 5 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  reasonPill: {
    backgroundColor: COLORS.alertSoft,
    borderWidth: 1.5,
    borderColor: COLORS.alert,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  reasonText: {
    color: COLORS.alert,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1,
  },
  warningTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.9,
    textAlign: 'center',
  },
  warningSub: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
  unlockBtn: {
    marginTop: 6,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.alert,
    borderRadius: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  unlockText: {
    color: COLORS.alert,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1,
  },
  shutterLip: {
    position: 'absolute',
    bottom: 18,
    width: '40%',
    alignItems: 'center',
  },
  lipGroove: {
    width: 64,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.border,
  },
});
