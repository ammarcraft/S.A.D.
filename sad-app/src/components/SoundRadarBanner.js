import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';

/**
 * Floating acoustic radar HUD banner triggered when ANC Sound Radar detects
 * a sharp room knock or voice call-out (or via Test Knock).
 */
export default function SoundRadarBanner({ visible, source }) {
  const pulse = useRef(new Animated.Value(0.6)).current;

  useEffect(() => {
    if (!visible) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 320, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 320, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [visible, pulse]);

  if (!visible) return null;

  return (
    <Animated.View pointerEvents="none" style={[styles.banner, { opacity: pulse }]}>
      <View style={styles.dot} />
      <View style={styles.textCol}>
        <Text style={styles.title}>Knock! Knock!</Text>
        <Text style={styles.sub}>
          Ambient knock or call-out ({source || 'LOCAL MIC'}) • SENT TO PC
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    top: 122,
    alignSelf: 'center',
    zIndex: 9998,
    elevation: 9998,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: '#FF6D00',
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 2,
    backgroundColor: COLORS.amber,
  },
  textCol: {
    gap: 1,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 11.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.9,
  },
  sub: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.6,
  },
});
