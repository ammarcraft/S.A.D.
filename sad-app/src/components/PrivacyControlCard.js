import React from 'react';
import {
  Linking,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { usePrivacy } from '../context/PrivacyContext';

/**
 * High-visibility dark-bento Master Privacy Kill-Switch ("PHONE ACCESS: ON / OFF").
 * Features a tactile ON / OFF toggle switch, FULL ACCESS vs PRIVACY LOCK banner,
 * and a compact [OS PERMISSIONS] button calling Linking.openSettings().
 */
export default function PrivacyControlCard({ compact = false, style }) {
  const { isAccessEnabled, toggleAccess } = usePrivacy();

  const accentColor = isAccessEnabled ? COLORS.accent : COLORS.alert;
  const statusText = isAccessEnabled
    ? 'FULL ACCESS: ACTIVE'
    : 'PRIVACY LOCK: ALL ACCESS CUT';

  const handleOpenSettings = () => {
    Haptics.selectionAsync().catch(() => {});
    Linking.openSettings().catch(() => {});
  };

  return (
    <View
      style={[
        styles.card,
        compact && styles.cardCompact,
        {
          borderColor: accentColor,
          backgroundColor: isAccessEnabled ? '#172326' : '#25181C',
        },
        style,
      ]}
    >
      <View style={styles.leftCol}>
        <View style={styles.titleRow}>
          <View
            style={[
              styles.led,
              {
                backgroundColor: accentColor,
                shadowColor: accentColor,
              },
            ]}
          />
          <Text style={styles.title}>
            PHONE ACCESS: {isAccessEnabled ? 'ON' : 'OFF'}
          </Text>
        </View>
        <Text
          numberOfLines={1}
          style={[styles.statusText, { color: accentColor }]}
        >
          {statusText}
        </Text>
      </View>

      <View style={styles.rightCol}>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={handleOpenSettings}
          style={styles.osBtn}
        >
          <Text style={styles.osBtnText}>[OS PERMISSIONS]</Text>
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.85}
          onPress={toggleAccess}
          style={[
            styles.switchShell,
            {
              borderColor: accentColor,
              backgroundColor: isAccessEnabled ? COLORS.accentSoft : 'rgba(229,115,115,0.16)',
            },
          ]}
          accessibilityRole="switch"
          accessibilityState={{ checked: isAccessEnabled }}
        >
          <Text style={[styles.switchLabel, { color: accentColor }]}>
            {isAccessEnabled ? 'ON' : 'OFF'}
          </Text>
          <Switch
            value={isAccessEnabled}
            onValueChange={toggleAccess}
            trackColor={{ false: '#3E272A', true: '#225954' }}
            thumbColor={isAccessEnabled ? COLORS.accent : COLORS.alert}
            ios_backgroundColor="#3E272A"
            style={styles.nativeSwitch}
          />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '94%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderWidth: 2,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  cardCompact: {
    width: '100%',
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  leftCol: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  led: {
    width: 8,
    height: 8,
    borderRadius: 2,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 5,
    elevation: 3,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  statusText: {
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  rightCol: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  osBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 5,
  },
  osBtnText: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  switchShell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1.5,
    borderRadius: 6,
    paddingLeft: 7,
    paddingRight: 2,
    paddingVertical: 1,
  },
  switchLabel: {
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  nativeSwitch: {
    transform: [{ scaleX: 0.88 }, { scaleY: 0.88 }],
  },
});
