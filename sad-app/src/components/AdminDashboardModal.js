import React, { useState } from 'react';
import {
  Image,
  Modal,
  Platform,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { TacticalBlock } from './TacticalBlock';
import PrivacyControlCard from './PrivacyControlCard';

function formatLogTime(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch (_e) {
    return '--:--:--';
  }
}

/**
 * Hacktoberfest Modular Block Admin Console Modal.
 * Shows KPIs, Enrolled Biometric Directory (Avatar + PNG snapshots + authority flags),
 * "SYNC ALL USERS TO PC" action, chronological Audit Log Feed, and + Enroll New User.
 */
export default function AdminDashboardModal({
  visible,
  onClose,
  users,
  activeUser,
  securityLogs,
  bridgeStatus,
  onDeleteUser,
  onClearLogs,
  onEnrollNewUser,
  onSyncAllToPc,
  showGrantNotiAccess,
  onGrantNotiAccess,
}) {
  const [syncBadge, setSyncBadge] = useState(null);

  const breachCount = securityLogs.filter(
    (l) => l.type && l.type.startsWith('PRIVACY_BREACH')
  ).length;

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
            <Text style={styles.title}>[+] S.A.D. // ADMIN CONSOLE</Text>
            <Text style={styles.subtitle}>BIOMETRIC VAULT & AUTHORITY SYNC</Text>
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

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <PrivacyControlCard compact style={{ marginBottom: 8 }} />

          <Text style={styles.sectionHeader}>[01 // SYSTEM OVERVIEW KPI]</Text>
          <View style={styles.kpiRow}>
            <TacticalBlock style={styles.kpiCard} padding={12}>
              <Text style={styles.kpiValue}>{users.length}</Text>
              <Text style={styles.kpiLabel}>ENROLLED USERS</Text>
            </TacticalBlock>
            <TacticalBlock style={styles.kpiCard} padding={12}>
              <Text numberOfLines={1} style={styles.kpiValue}>
                {activeUser?.name || 'NONE'}
              </Text>
              <Text style={styles.kpiLabel}>ACTIVE SESSION</Text>
            </TacticalBlock>
          </View>
          <View style={styles.kpiRow}>
            <TacticalBlock
              style={styles.kpiCard}
              borderColor={breachCount > 0 ? COLORS.alert : COLORS.border}
              padding={12}
            >
              <Text
                style={[
                  styles.kpiValue,
                  breachCount > 0 && { color: COLORS.alert },
                ]}
              >
                {breachCount}
              </Text>
              <Text style={styles.kpiLabel}>BREACHES BLOCKED</Text>
            </TacticalBlock>
            <TacticalBlock style={styles.kpiCard} padding={12}>
              <Text style={[styles.kpiValue, { color: COLORS.amber }]}>
                {String(bridgeStatus || 'disconnected').toUpperCase()}
              </Text>
              <Text style={styles.kpiLabel}>PC BRIDGE</Text>
            </TacticalBlock>
          </View>

          <View style={styles.actionRow}>
            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                onEnrollNewUser();
              }}
              style={[styles.enrollBtn, { flex: 1 }]}
            >
              <Text style={styles.enrollBtnText}>+ Enroll New User</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                const count = onSyncAllToPc ? onSyncAllToPc() : 0;
                setSyncBadge(`SYNCED ${count} USER(S)`);
                setTimeout(() => setSyncBadge(null), 2000);
              }}
              style={[styles.syncAllBtn, { flex: 1 }]}
            >
              <Text style={styles.syncAllText}>
                {syncBadge || 'SYNC ALL USERS TO PC'}
              </Text>
            </TouchableOpacity>
          </View>

          {showGrantNotiAccess && onGrantNotiAccess && (
            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                onGrantNotiAccess();
              }}
              style={styles.grantNotiBtn}
            >
              <Text style={styles.grantNotiText}>
                [GRANT NOTI ACCESS] • ENABLE ANDROID COMMS RELAY
              </Text>
            </TouchableOpacity>
          )}

          <Text style={styles.sectionHeader}>[02 // ENROLLED BIOMETRIC DIRECTORY]</Text>
          {users.length === 0 ? (
            <TacticalBlock padding={14}>
              <Text style={styles.emptyText}>No biometric profiles stored.</Text>
            </TacticalBlock>
          ) : (
            users.map((u) => {
              const p = u.permissions || { airMouse: true, teleport: true, deskMute: true };
              return (
                <TacticalBlock key={u.id} padding={12}>
                  <View style={styles.userTop}>
                    <View style={styles.userIdent}>
                      {u.avatarPhoto ? (
                        <Image source={{ uri: u.avatarPhoto }} style={styles.avatarImg} />
                      ) : (
                        <View style={styles.avatarBox}>
                          <Text style={{ fontSize: 14 }}>{u.avatarIcon || '⚡'}</Text>
                        </View>
                      )}
                      <View>
                        <Text style={styles.userName}>{u.name}</Text>
                        <View style={styles.roleBadge}>
                          <Text style={styles.roleBadgeText}>{u.role}</Text>
                        </View>
                      </View>
                    </View>

                    <TouchableOpacity
                      activeOpacity={0.78}
                      onPress={() => {
                        Haptics.notificationAsync(
                          Haptics.NotificationFeedbackType.Warning
                        ).catch(() => {});
                        onDeleteUser(u.id);
                      }}
                      style={styles.deleteBtn}
                    >
                      <Text style={styles.deleteText}>Delete User</Text>
                    </TouchableOpacity>
                  </View>

                  {/* Captured PNG Snapshot Previews */}
                  <View style={styles.thumbRow}>
                    {[
                      { uri: u.faceRightPhoto || u.faceBarePhoto, label: 'R-FACE' },
                      { uri: u.faceLeftPhoto || u.faceGlassesPhoto, label: 'L-FACE' },
                      { uri: u.handRightPhoto || u.rightIndexPhoto, label: 'R-HAND' },
                      { uri: u.handLeftPhoto || u.leftIndexPhoto, label: 'L-HAND' },
                    ].map((t) => (
                      <View key={t.label} style={styles.thumbBox}>
                        {t.uri ? (
                          <Image source={{ uri: t.uri }} style={styles.thumbImg} />
                        ) : (
                          <View style={styles.thumbEmpty}>
                            <Text style={styles.thumbEmptyText}>N/A</Text>
                          </View>
                        )}
                        <Text style={styles.thumbLabel}>{t.label}</Text>
                      </View>
                    ))}
                  </View>

                  <View style={styles.permRow}>
                    <Text style={[styles.permBadge, p.airMouse ? styles.permOn : styles.permOff]}>
                      AIR:{p.airMouse ? 'ON' : 'LOCK'}
                    </Text>
                    <Text style={[styles.permBadge, p.teleport ? styles.permOn : styles.permOff]}>
                      OCR:{p.teleport ? 'ON' : 'LOCK'}
                    </Text>
                    <Text style={[styles.permBadge, p.deskMute ? styles.permOn : styles.permOff]}>
                      MUTE:{p.deskMute ? 'ON' : 'LOCK'}
                    </Text>
                  </View>

                  <View style={styles.hashGrid}>
                    <Text style={styles.hashItem}>
                      FACE R/L: {u.faceRightHash || u.faceWithoutGlasses?.hash || '--'} / {u.faceLeftHash || u.faceWithGlasses?.hash || '--'}
                    </Text>
                    <Text style={[styles.hashItem, { color: COLORS.amber }]}>
                      HAND R/L: {u.handRightHash || u.rightIndexSignature?.hash || '--'} / {u.handLeftHash || u.leftIndexSignature?.hash || '--'}
                    </Text>
                  </View>
                </TacticalBlock>
              );
            })
          )}

          <View style={styles.logHeaderRow}>
            <Text style={styles.sectionHeader}>[03 // SECURITY & AUDIT FEED]</Text>
            <TouchableOpacity
              activeOpacity={0.78}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onClearLogs();
              }}
              style={styles.clearLogsBtn}
            >
              <Text style={styles.clearLogsText}>Clear Logs</Text>
            </TouchableOpacity>
          </View>

          {securityLogs.length === 0 ? (
            <TacticalBlock padding={14}>
              <Text style={styles.emptyText}>Audit feed is clean.</Text>
            </TacticalBlock>
          ) : (
            securityLogs.map((log) => {
              const isAlert =
                log.type?.startsWith('PRIVACY_BREACH') || log.type === 'LOGIN_FAILED';
              return (
                <View
                  key={log.id}
                  style={[styles.logRow, isAlert && styles.logRowAlert]}
                >
                  <View style={styles.logTop}>
                    <Text style={[styles.logType, isAlert && { color: COLORS.alert }]}>
                      {log.type}
                    </Text>
                    <Text style={styles.logTime}>{formatLogTime(log.timestamp)}</Text>
                  </View>
                  <Text style={styles.logDetail}>
                    {log.userName} • {log.detail}
                  </Text>
                </View>
              );
            })
          )}
        </ScrollView>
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
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: COLORS.block,
    borderBottomWidth: 2,
    borderBottomColor: COLORS.border,
  },
  title: {
    color: COLORS.accent,
    fontSize: 13.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1.2,
  },
  subtitle: {
    color: COLORS.amber,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginTop: 2,
  },
  closeBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  closeText: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    gap: 12,
    paddingBottom: 32,
  },
  sectionHeader: {
    color: COLORS.amber,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 1,
    marginTop: 4,
  },
  kpiRow: {
    flexDirection: 'row',
    gap: 12,
  },
  kpiCard: {
    flex: 1,
  },
  kpiValue: {
    color: COLORS.accent,
    fontSize: 16,
    fontFamily: 'monospace',
    fontWeight: '900',
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  kpiLabel: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginTop: 2,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  enrollBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  enrollBtnText: {
    color: COLORS.accent,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  syncAllBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  syncAllText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  grantNotiBtn: {
    backgroundColor: '#1F1711',
    borderWidth: 2,
    borderColor: '#FF6D00',
    borderRadius: 8,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
    marginTop: 2,
  },
  grantNotiText: {
    color: '#FF6D00',
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  userTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    marginBottom: 8,
  },
  userIdent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  avatarImg: {
    width: 34,
    height: 34,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
  },
  avatarBox: {
    width: 34,
    height: 34,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  userName: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  roleBadge: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 1,
    marginTop: 2,
  },
  roleBadgeText: {
    color: COLORS.accent,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  deleteBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  deleteText: {
    color: COLORS.alert,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  thumbRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 8,
  },
  thumbBox: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    padding: 3,
    alignItems: 'center',
    gap: 3,
  },
  thumbImg: {
    width: '100%',
    height: 44,
    borderRadius: 3,
  },
  thumbEmpty: {
    width: '100%',
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbEmptyText: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
  },
  thumbLabel: {
    color: COLORS.textSecondary,
    fontSize: 8,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  permRow: {
    flexDirection: 'row',
    gap: 6,
    marginBottom: 6,
  },
  permBadge: {
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  permOn: {
    color: COLORS.accent,
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  permOff: {
    color: COLORS.alert,
    borderColor: COLORS.alert,
    backgroundColor: COLORS.alertSoft,
  },
  hashGrid: {
    gap: 3,
  },
  hashItem: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  logHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
  },
  clearLogsBtn: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  clearLogsText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  logRow: {
    backgroundColor: COLORS.block,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.accent,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 2,
  },
  logRowAlert: {
    borderLeftColor: COLORS.alert,
  },
  logTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  logType: {
    color: COLORS.accent,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  logTime: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  logDetail: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
});
