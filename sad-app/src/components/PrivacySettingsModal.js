import React from 'react';
import {
  Linking,
  Modal,
  Platform,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { usePrivacy } from '../context/PrivacyContext';
import PrivacyControlCard from './PrivacyControlCard';
import { TacticalBlock } from './TacticalBlock';

/**
 * Sleek dark-bento Privacy & System Settings Modal.
 * Hosts the Master PHONE ACCESS: ON / OFF kill-switch, [OS PERMISSIONS],
 * and optional Android Notification Access shortcut without cluttering the main HUD.
 */
export default function PrivacySettingsModal({
  visible,
  onClose,
  hasNativeCommsModule = false,
  notificationAccessEnabled = true,
  onOpenNotificationAccess,
}) {
  const { isAccessEnabled } = usePrivacy();
  const topInset = Platform.OS === 'android' ? RNStatusBar.currentHeight || 24 : 44;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={false}
      onRequestClose={onClose}
    >
      <View style={[styles.root, { paddingTop: topInset }]}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>[+] PRIVACY & SYSTEM SETTINGS</Text>
            <Text style={styles.subtitle}>MASTER PHONE ACCESS & ANDROID PERMISSIONS</Text>
          </View>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onClose();
            }}
            style={styles.closeBtn}
          >
            <Text style={styles.closeText}>CLOSE</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.body}>
          <PrivacyControlCard style={{ width: '100%' }} />

          <TacticalBlock borderColor={COLORS.border} padding={14}>
            <Text style={styles.sectionTitle}>[SYSTEM PERMISSIONS & BRIDGE STATUS]</Text>
            <Text style={styles.desc}>
              {isAccessEnabled
                ? 'Master switch is ON. Camera, microphone radar, notifications, and PC WebSocket streams are authorized.'
                : 'PRIVACY LOCK is ON. Camera optics, microphone recording, notification forwarding, and outbound WebSocket telemetry are cut.'}
            </Text>

            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                Linking.openSettings().catch(() => {});
              }}
              style={styles.osPermBtn}
            >
              <Text style={styles.osPermText}>[OS PERMISSIONS] • OPEN ANDROID APP SETTINGS</Text>
            </TouchableOpacity>

            {hasNativeCommsModule && (
              <View style={styles.notiRow}>
                <Text
                  style={[
                    styles.notiStatus,
                    { color: notificationAccessEnabled ? COLORS.accent : '#FF6D00' },
                  ]}
                >
                  NOTIFICATION LISTENER: {notificationAccessEnabled ? 'ACTIVE' : 'NOT GRANTED'}
                </Text>
                {!notificationAccessEnabled && onOpenNotificationAccess && (
                  <TouchableOpacity
                    activeOpacity={0.82}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                      onOpenNotificationAccess();
                    }}
                    style={styles.grantBtn}
                  >
                    <Text style={styles.grantBtnText}>[GRANT NOTI ACCESS]</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </TacticalBlock>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
    paddingBottom: 36,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.border,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  subtitle: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  closeBtn: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  closeText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  body: {
    padding: 14,
    gap: 12,
  },
  sectionTitle: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    marginBottom: 6,
  },
  desc: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    lineHeight: 15,
    marginBottom: 12,
  },
  osPermBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  osPermText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  notiRow: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 8,
  },
  notiStatus: {
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  grantBtn: {
    backgroundColor: '#1F1711',
    borderWidth: 1.5,
    borderColor: '#FF6D00',
    borderRadius: 6,
    paddingVertical: 8,
    alignItems: 'center',
  },
  grantBtnText: {
    color: '#FF6D00',
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
});
