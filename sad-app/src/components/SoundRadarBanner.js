import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';

/**
 * Floating acoustic radar HUD banner triggered when ANC Sound Radar detects
 * a sharp room knock / doorbell spike (or via Test Knock Alert).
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
        <Text style={styles.title}>AMBIENT SOUND RADAR // KNOCK DETECTED</Text>
        <Text style={styles.sub}>
          SRC: {source || 'LOCAL MIC'} • FORWARDED TO PC HUD
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  banner: {
    position: 'absolute',
    top: 126,
    alignSelf: 'center',
    zIndex: 35,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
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
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.9,
  },
  sub: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.8,
  },
});
