import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS, MODES } from '../constants/theme';

/**
 * Tactile Hacktoberfest 3-segment block switcher (01 GUARD | 02 AIR MOUSE | 03 TELEPORT)
 * with Haptics.selectionAsync() on every switch.
 */
export default function ModeSegmentBar({ activeMode, onSelectMode }) {
  return (
    <View style={styles.shadowWrap}>
      <View style={styles.hardShadow} pointerEvents="none" />
      <View style={styles.container}>
        {MODES.map((mode) => {
          const selected = mode.id === activeMode.id;
          return (
            <TouchableOpacity
              key={mode.id}
              activeOpacity={0.82}
              onPress={() => {
                if (mode.id !== activeMode.id) {
                  Haptics.selectionAsync().catch(() => {});
                  onSelectMode(mode);
                }
              }}
              style={[styles.segment, selected && styles.segmentActive]}
            >
              <Text
                numberOfLines={1}
                style={[styles.segmentText, selected && styles.segmentTextActive]}
              >
                {mode.segmentLabel}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  shadowWrap: {
    width: '94%',
    alignSelf: 'center',
    position: 'relative',
  },
  hardShadow: {
    position: 'absolute',
    top: 3,
    left: 3,
    right: -3,
    bottom: -3,
    borderRadius: 8,
    backgroundColor: COLORS.shadow,
  },
  container: {
    flexDirection: 'row',
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    padding: 4,
    gap: 4,
  },
  segment: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentActive: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
  },
  segmentText: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  segmentTextActive: {
    color: COLORS.accent,
    fontWeight: '900',
  },
});
