import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';

/**
 * Neo-brutalist modular bento block with 2px solid #323A48 border,
 * hard 4px #0B0D11 offset shadow, and [+] corner registration markers.
 */
export function TacticalBlock({
  children,
  style,
  borderColor = COLORS.border,
  backgroundColor,
  showCorners = true,
  padding = 10,
}) {
  return (
    <View style={[styles.shadowWrap, style]}>
      <View style={styles.hardShadow} pointerEvents="none" />
      <View
        style={[
          styles.blockFace,
          { borderColor, padding },
          backgroundColor ? { backgroundColor } : null,
        ]}
      >
        {showCorners && (
          <View pointerEvents="none" style={styles.cornerLayer}>
            <Text style={styles.cornerMark}>[+]</Text>
            <Text style={styles.cornerMark}>[+]</Text>
          </View>
        )}
        {children}
      </View>
    </View>
  );
}

/**
 * Segmented Game-Style Progress Bar ([■■■■■■□□□□]).
 */
export function SegmentedBar({ progress = 0, segments = 10, color = COLORS.amber, label }) {
  const clamped = Math.max(0, Math.min(1, progress));
  const filledCount = Math.round(clamped * segments);
  const pct = Math.round(clamped * 100);

  return (
    <View style={styles.barWrap}>
      <View style={styles.segmentsRow}>
        <Text style={styles.bracket}>[</Text>
        {Array.from({ length: segments }).map((_, i) => (
          <View
            key={i}
            style={[
              styles.segmentCell,
              i < filledCount
                ? { backgroundColor: color, borderColor: color }
                : styles.segmentEmpty,
            ]}
          />
        ))}
        <Text style={styles.bracket}>]</Text>
      </View>
      <Text style={[styles.pctText, { color }]}>
        {label ? `${label} ${pct}%` : `${pct}%`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  shadowWrap: {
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
  blockFace: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderRadius: 8,
    position: 'relative',
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  cornerLayer: {
    position: 'absolute',
    top: 2,
    left: 5,
    right: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    opacity: 0.45,
  },
  cornerMark: {
    color: COLORS.textSecondary,
    fontSize: 8,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  barWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  segmentsRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  bracket: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  segmentCell: {
    flex: 1,
    height: 11,
    borderRadius: 2,
    borderWidth: 1,
  },
  segmentEmpty: {
    backgroundColor: COLORS.bg,
    borderColor: COLORS.border,
  },
  pctText: {
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
