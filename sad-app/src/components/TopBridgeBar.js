import React from 'react';
import {
  Image,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';

/**
 * Hacktoberfest Modular Block Top HUD Bar:
 * - Operator Avatar/Logo + Name + Eyewear Tag + [ADMIN] + [LOGOUT]
 * - WebSocket PC Bridge bar (192.168.1.248:8765, LINK toggle, live ms ping)
 * - Sensor Cascading FPS pill (3 FPS [ECO] vs 20 FPS [BOOST])
 */
export default function TopBridgeBar({
  activeUser,
  eyewearTag,
  onOpenAdmin,
  onOpenSettings,
  isAccessEnabled = true,
  onLogout,
  address,
  onChangeAddress,
  bridgeStatus,
  connectionHint,
  isUsbMode = false,
  onToggleUsb,
  latencyMs,
  onToggleConnect,
  activeMode,
  frameTick,
  isShieldActive,
}) {
  const isConnected = bridgeStatus === 'connected';
  const isBusy = bridgeStatus === 'connecting' || bridgeStatus === 'reconnecting';

  const ledColor = isShieldActive
    ? COLORS.alert
    : isConnected
    ? COLORS.accent
    : isBusy
    ? COLORS.amber
    : COLORS.textSecondary;

  const buttonLabel = isConnected ? 'CONNECTED' : isBusy ? 'WAIT' : 'LINK';
  const pulseOn = frameTick % 2 === 0;

  return (
    <View style={styles.wrapper}>
      {/* Row 1: Avatar + Operator + Eyewear Tag + [ADMIN] + [LOGOUT] */}
      <View style={styles.sessionBar}>
        <View style={styles.userLeft}>
          <View
            style={[
              styles.led,
              {
                backgroundColor: ledColor,
                opacity: isBusy && !pulseOn ? 0.35 : 1,
              },
            ]}
          />
          {activeUser?.avatarPhoto ? (
            <Image source={{ uri: activeUser.avatarPhoto }} style={styles.avatarImg} />
          ) : (
            <View style={styles.avatarBadge}>
              <Text style={styles.avatarIcon}>{activeUser?.avatarIcon || '⚡'}</Text>
            </View>
          )}
          <Text numberOfLines={1} style={styles.userName}>
            {activeUser?.name || 'OPERATOR'}
          </Text>
          <View style={styles.eyewearPill}>
            <Text numberOfLines={1} style={styles.eyewearText}>
              {eyewearTag || 'BARE FACE'}
            </Text>
          </View>
        </View>

        <View style={styles.sessionActions}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onOpenAdmin();
            }}
            style={styles.adminBtn}
          >
            <Text style={styles.adminBtnText}>[ADMIN]</Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              if (onOpenSettings) onOpenSettings();
            }}
            style={[
              styles.settingsBtn,
              !isAccessEnabled && { borderColor: COLORS.alert },
            ]}
            accessibilityLabel="Privacy and System Settings"
          >
            <Ionicons
              name="settings-outline"
              size={13}
              color={isAccessEnabled ? COLORS.accent : COLORS.alert}
            />
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              onLogout();
            }}
            style={styles.logoutBtn}
            accessibilityLabel="Logout"
          >
            <Ionicons name="log-out-outline" size={14} color={COLORS.amber} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Row 2: Modular Block WebSocket Bar */}
      <View style={styles.bridgeBar}>
        <View style={styles.inputShell}>
          <Text style={styles.wsPrefix}>ws://</Text>
          <TextInput
            value={address}
            onChangeText={(txt) => onChangeAddress(txt.replace(/\s+/g, ''))}
            placeholder="192.168.1.248:8765"
            placeholderTextColor={COLORS.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
            style={styles.ipInput}
            editable={!isConnected}
            selectTextOnFocus
          />
        </View>

        {onToggleUsb && (
          <TouchableOpacity
            activeOpacity={0.78}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onToggleUsb();
            }}
            style={[styles.usbBtn, isUsbMode && styles.usbBtnActive]}
          >
            <Text style={[styles.usbText, isUsbMode && { color: COLORS.accent }]}>
              [USB]
            </Text>
          </TouchableOpacity>
        )}

        <View style={styles.pingBox}>
          <Text style={styles.pingValue}>
            {isConnected && latencyMs != null ? `${latencyMs}` : '--'}
          </Text>
          <Text style={styles.pingUnit}>ms</Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.78}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            onToggleConnect();
          }}
          style={[
            styles.linkBtn,
            isConnected && styles.linkBtnActive,
            isBusy && styles.linkBtnBusy,
          ]}
        >
          <Text
            style={[
              styles.linkBtnText,
              isConnected && styles.linkBtnTextActive,
              isBusy && { color: COLORS.amber },
            ]}
          >
            {buttonLabel}
          </Text>
        </TouchableOpacity>

        {!isConnected && connectionHint && (
          <Text style={styles.hintText}>{connectionHint}</Text>
        )}
      </View>

      {/* Row 3: Sensor Cascading FPS Pill */}
      <View style={styles.cascadeRow}>
        <View style={[styles.telemetryPill, isShieldActive && styles.telemetryPillAlert]}>
          <View
            style={[
              styles.cascadeDot,
              {
                backgroundColor: isShieldActive ? COLORS.alert : COLORS.amber,
                opacity: pulseOn ? 1 : 0.35,
              },
            ]}
          />
          <Text
            style={[
              styles.telemetryText,
              isShieldActive && { color: COLORS.alert },
            ]}
          >
            {isShieldActive
              ? 'PRIVACY SHUTTER // 3 FPS [SAFE]'
              : activeMode.telemetryLabel}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '94%',
    alignSelf: 'center',
    paddingTop: 4,
    gap: 5,
  },
  sessionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  userLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  led: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
  avatarImg: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
  },
  avatarBadge: {
    width: 22,
    height: 22,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    backgroundColor: COLORS.block,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarIcon: {
    fontSize: 12,
  },
  userName: {
    color: COLORS.textPrimary,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
    maxWidth: 82,
  },
  eyewearPill: {
    backgroundColor: COLORS.block,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  eyewearText: {
    color: COLORS.accent,
    fontSize: 8,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  sessionActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  adminBtn: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  adminBtnText: {
    color: COLORS.accent,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  settingsBtn: {
    width: 26,
    height: 24,
    borderRadius: 6,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutBtn: {
    width: 26,
    height: 24,
    borderRadius: 6,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bridgeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 6,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  inputShell: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bg,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 7,
    height: 26,
  },
  wsPrefix: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    marginRight: 2,
  },
  ipInput: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    paddingVertical: 0,
  },
  pingBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 2,
    minWidth: 28,
    justifyContent: 'flex-end',
  },
  usbBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 5,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  usbBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  usbText: {
    color: COLORS.textSecondary,
    fontSize: 8,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  hintText: {
    color: COLORS.alert,
    fontSize: 7.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  pingValue: {
    color: COLORS.amber,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  pingUnit: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  linkBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 9,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkBtnActive: {
    backgroundColor: COLORS.accentSoft,
    borderColor: COLORS.accent,
  },
  linkBtnBusy: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  linkBtnText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  linkBtnTextActive: {
    color: COLORS.accent,
  },
  cascadeRow: {
    alignItems: 'center',
  },
  telemetryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  telemetryPillAlert: {
    borderColor: COLORS.alert,
  },
  cascadeDot: {
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  telemetryText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    letterSpacing: 0.9,
    fontVariant: ['tabular-nums'],
  },
});
