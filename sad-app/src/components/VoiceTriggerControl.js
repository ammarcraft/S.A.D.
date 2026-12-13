import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS, MODES } from '../constants/theme';

/**
 * Hands-Free Always-On Voice Trigger block.
 * Driven automatically by continuous WebView SpeechRecognition ("MIC: LISTENING (HANDS-FREE)")
 * with last heard phrase readout and compact fallback chips if Web Speech is unavailable.
 */
export default function VoiceTriggerControl({
  voiceEnabled,
  voiceAvailable,
  voiceActive,
  lastHeardPhrase,
  lastTriggeredCmd,
  onToggleVoice,
  onManualCommand,
}) {
  return (
    <View style={styles.block}>
      <View style={styles.topRow}>
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            onToggleVoice();
          }}
          style={[
            styles.micBadge,
            voiceEnabled && (voiceActive || voiceAvailable) && styles.micBadgeActive,
          ]}
        >
          <View
            style={[
              styles.led,
              {
                backgroundColor: voiceEnabled
                  ? voiceActive
                    ? COLORS.accent
                    : COLORS.amber
                  : COLORS.textSecondary,
              },
            ]}
          />
          <Text
            style={[
              styles.micText,
              voiceEnabled && { color: voiceActive ? COLORS.accent : COLORS.amber },
            ]}
          >
            {voiceEnabled
              ? voiceActive
                ? 'MIC: LISTENING (HANDS-FREE)'
                : voiceAvailable
                ? 'MIC: ARMED (HANDS-FREE)'
                : 'VOICE: FALLBACK CHIPS'
              : 'MIC: MUTED'}
          </Text>
        </TouchableOpacity>

        <Text numberOfLines={1} style={styles.phraseText}>
          {lastTriggeredCmd
            ? `CMD:${lastTriggeredCmd}`
            : lastHeardPhrase
            ? `"${lastHeardPhrase}"`
            : 'SAY "SWITCH PC" / "GUARD" / "LOCK"'}
        </Text>
      </View>

      {!voiceAvailable && (
        <View style={styles.fallbackRow}>
          {[
            { label: 'Switch PC', cmd: 'SWITCH_PC', mode: MODES[1] },
            { label: 'Guard', cmd: 'GUARD_MODE', mode: MODES[0] },
            { label: 'Teleport', cmd: 'TELEPORT', mode: MODES[2] },
            { label: 'Click', cmd: 'CLICK' },
            { label: 'Lock', cmd: 'LOCK' },
          ].map((item) => (
            <TouchableOpacity
              key={item.cmd}
              activeOpacity={0.8}
              onPress={() => onManualCommand(item.cmd, item.label)}
              style={styles.chip}
            >
              <Text style={styles.chipText}>"{item.label}"</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 5,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  micBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  micBadgeActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  led: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  micText: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  phraseText: {
    flex: 1,
    color: COLORS.amber,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    textAlign: 'right',
  },
  fallbackRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  chip: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  chipText: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
});
