import React, { useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { TacticalBlock } from './TacticalBlock';

function WhatsAppSvg({ size = 20 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M12 2C6.48 2 2 6.32 2 11.65c0 2.04.66 3.94 1.79 5.5L2.5 22l5.02-1.26A10.17 10.17 0 0 0 12 21.3c5.52 0 10-4.32 10-9.65C22 6.32 17.52 2 12 2Z"
        fill="#25D366"
      />
      <Path
        d="M16.58 14.37c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-.24-.12-1.01-.37-1.93-1.18-.71-.63-1.2-1.42-1.34-1.66-.14-.24-.02-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.4-.54-.41h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2 0 1.18.86 2.32.98 2.48.12.16 1.69 2.58 4.1 3.62.57.25 1.02.4 1.37.51.58.18 1.1.16 1.52.1.46-.07 1.42-.58 1.62-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28Z"
        fill="#FFFFFF"
      />
    </Svg>
  );
}

function GmailSvg({ size = 20 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d="M2 7.5V18a2 2 0 0 0 2 2h3v-8.8L2 7.5Z" fill="#4285F4" />
      <Path d="M22 7.5V18a2 2 0 0 1-2 2h-3v-8.8L22 7.5Z" fill="#34A853" />
      <Path d="M17 11.2V20h0V7.2l5-3.2a2 2 0 0 1 0 3.5l-5 3.7Z" fill="#FBBC05" />
      <Path d="M2 7.5A2 2 0 0 1 4.9 4l7.1 5.3L19.1 4A2 2 0 0 1 22 7.5l-10 7.4L2 7.5Z" fill="#EA4335" />
    </Svg>
  );
}

function MessagesSvg({ size = 20 }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 4h11a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H9l-4 3.2V7a3 3 0 0 1 3-3Z"
        fill="#1A73E8"
      />
      <Path
        d="M8.5 8.5h11a2.5 2.5 0 0 1 2.5 2.5v5.8a2.5 2.5 0 0 1-2.5 2.5H13l-3.5 2.7v-2.7H8.5A2.5 2.5 0 0 1 6 16.8V11a2.5 2.5 0 0 1 2.5-2.5Z"
        fill="#4A9AF5"
      />
      <Path d="M9.5 12.2h8v1.3h-8v-1.3Zm0 2.6h5.5v1.3H9.5v-1.3Z" fill="#FFFFFF" />
    </Svg>
  );
}

const APP_TABS = [
  { id: 'whatsapp', SvgIcon: WhatsAppSvg },
  { id: 'gmail', SvgIcon: GmailSvg },
  { id: 'messages', SvgIcon: MessagesSvg },
];

export default function NotificationHubCard({ notiGroups = {}, onClearAll }) {
  const [activeApp, setActiveApp] = useState('whatsapp');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedTitle, setSelectedTitle] = useState(null);

  const countFor = (appId) => {
    const bucket = notiGroups?.[appId] || {};
    return Object.values(bucket).reduce(
      (acc, g) => acc + (Array.isArray(g?.items) ? g.items.length : 0),
      0
    );
  };

  const totalCount =
    countFor('whatsapp') + countFor('gmail') + countFor('messages');
  if (totalCount === 0) return null;

  const activeBucket = notiGroups?.[activeApp] || {};
  const groupsList = Object.values(activeBucket).sort((a, b) => {
    const tA = Number(a?.items?.[0]?.timestamp) || 0;
    const tB = Number(b?.items?.[0]?.timestamp) || 0;
    return tB - tA;
  });

  const selectedGroup = selectedTitle ? activeBucket[selectedTitle] || null : null;

  const handleCopyOtp = async (code) => {
    if (!code) return;
    await Clipboard.setStringAsync(String(code)).catch(() => {});
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  };

  return (
    <View style={styles.wrap}>
      <TacticalBlock
        borderColor="#243044"
        backgroundColor="#0B0F17"
        padding={10}
        style={styles.card}
      >
        <View style={styles.headRow}>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              setDrawerOpen((v) => !v);
            }}
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
          >
            <Text style={styles.headTitle}>[+] NOTIFICATIONS ({totalCount})</Text>
            <Text style={styles.headToggle}>{drawerOpen ? '[HIDE]' : '[OPEN]'}</Text>
          </TouchableOpacity>
          {Boolean(onClearAll) && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
                setSelectedTitle(null);
                onClearAll();
              }}
              style={styles.clearAllBtn}
            >
              <Text style={styles.clearAllBtnText}>[CLEAR ALL]</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Brand SVG Logo Selector Tabs with Deep Black Active Surface + Drop Shadow */}
        <View style={styles.logoTabRow}>
          {APP_TABS.map(({ id, SvgIcon }) => {
            const isActive = activeApp === id;
            const c = countFor(id);
            return (
              <TouchableOpacity
                key={id}
                activeOpacity={0.85}
                accessibilityLabel={id}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setActiveApp(id);
                  setSelectedTitle(null);
                  if (!drawerOpen) setDrawerOpen(true);
                }}
                style={[styles.logoBtn, isActive && styles.logoBtnActive]}
              >
                <SvgIcon size={21} />
                <View style={[styles.countPill, isActive && styles.countPillActive]}>
                  <Text style={styles.countPillText}>{c}</Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>

        {drawerOpen && (
          <ScrollView
            style={styles.listScroll}
            contentContainerStyle={styles.listContent}
            nestedScrollEnabled
          >
            {groupsList.length === 0 ? (
              <Text style={styles.emptyText}>No messages stored in this channel yet.</Text>
            ) : (
              groupsList.map((g) => {
                const items = Array.isArray(g.items) ? g.items : [];
                const latest = items[0] || {};
                const snippet = g.isGroup && latest.sender
                  ? `${latest.sender}: ${latest.summary || latest.body || ''}`
                  : latest.subject && activeApp === 'gmail'
                  ? `${latest.subject} — ${latest.summary || ''}`
                  : latest.summary || latest.body || '';
                return (
                  <TouchableOpacity
                    key={g.compartmentTitle}
                    activeOpacity={0.82}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setSelectedTitle(g.compartmentTitle);
                    }}
                    style={styles.groupRow}
                  >
                    <View style={styles.groupTop}>
                      <View style={styles.groupTitleWrap}>
                        <Text numberOfLines={1} style={styles.groupName}>
                          {g.compartmentTitle}
                        </Text>
                        {Boolean(g.isGroup) && (
                          <View style={styles.groupTag}>
                            <Text style={styles.groupTagText}>GROUP</Text>
                          </View>
                        )}
                      </View>
                      <View style={styles.badgeRight}>
                        <Text style={styles.itemCountText}>{items.length}</Text>
                      </View>
                    </View>
                    <Text numberOfLines={1} style={styles.snippetText}>
                      {snippet}
                    </Text>
                    <Text style={styles.dateMetaText}>
                      {latest.dateTime || latest.time || 'NOW'}
                    </Text>
                  </TouchableOpacity>
                );
              })
            )}
          </ScrollView>
        )}
      </TacticalBlock>

      {/* Contact / Group Notification Drill-Down Modal */}
      <Modal
        visible={Boolean(selectedGroup)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedTitle(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View style={styles.modalTitleCol}>
                <Text numberOfLines={1} style={styles.modalTitle}>
                  {selectedGroup?.compartmentTitle || 'Thread'}
                </Text>
                <Text style={styles.modalSub}>
                  {selectedGroup?.isGroup
                    ? 'GROUP CHAT THREAD'
                    : selectedGroup?.senderEmail || `${selectedGroup?.items?.length || 0} NOTIFICATIONS`}
                </Text>
              </View>
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  setSelectedTitle(null);
                }}
                style={styles.closeBtn}
              >
                <Text style={styles.closeBtnText}>[X]</Text>
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalScroll} contentContainerStyle={styles.modalList}>
              {(selectedGroup?.items || []).map((it, idx) => (
                <View key={it.id || `n_${idx}`} style={styles.notiEntryCard}>
                  <View style={styles.notiEntryHead}>
                    <Text style={styles.notiLabelText}>
                      {selectedGroup?.isGroup
                        ? String(it.sender || 'Member').toUpperCase()
                        : `Noti ${idx + 1}`}
                    </Text>
                    <Text style={styles.notiDateText}>
                      {it.dateTime || it.time || '--:--'}
                    </Text>
                  </View>

                  {Boolean(it.subject) && activeApp === 'gmail' && (
                    <Text style={styles.notiSubj}>{it.subject}</Text>
                  )}

                  <Text style={styles.notiBodyText}>
                    {selectedGroup?.isGroup
                      ? `${it.sender || 'Member'}: ${it.summary || it.body || ''}`
                      : it.summary || it.body || ''}
                  </Text>

                  {(Boolean(it.otp) || Boolean(it.deletedOnPhone)) && (
                    <View style={styles.notiFooter}>
                      {Boolean(it.otp) && (
                        <TouchableOpacity
                          onPress={() => handleCopyOtp(it.otp)}
                          style={styles.otpBtn}
                        >
                          <Text style={styles.otpBtnText}>[COPY OTP: {it.otp}]</Text>
                        </TouchableOpacity>
                      )}
                      {Boolean(it.deletedOnPhone) && (
                        <Text style={styles.antiDelText}>DELETED ON PHONE • SAVED</Text>
                      )}
                    </View>
                  )}
                </View>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
  },
  card: {
    width: '94%',
    alignSelf: 'center',
    marginTop: 8,
  },
  headRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  clearAllBtn: {
    borderWidth: 1,
    borderColor: COLORS.alert,
    backgroundColor: 'rgba(229, 115, 115, 0.14)',
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  clearAllBtnText: {
    color: COLORS.alert,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  headTitle: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  headToggle: {
    color: '#00F0FF',
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  logoTabRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 8,
  },
  logoBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#1E2738',
    backgroundColor: '#141924',
  },
  logoBtnActive: {
    backgroundColor: '#05070B',
    borderColor: '#2E3A50',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.9,
    shadowRadius: 12,
    elevation: 10,
  },
  countPill: {
    backgroundColor: '#1E2636',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  countPillActive: {
    backgroundColor: '#1A2333',
    borderWidth: 1,
    borderColor: '#36445E',
  },
  countPillText: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  listScroll: {
    maxHeight: 190,
  },
  listContent: {
    gap: 6,
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    textAlign: 'center',
    paddingVertical: 10,
  },
  groupRow: {
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  groupTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  groupTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  groupName: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    flexShrink: 1,
  },
  groupTag: {
    borderWidth: 1,
    borderColor: '#00F0FF',
    backgroundColor: 'rgba(0, 240, 255, 0.10)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  groupTagText: {
    color: '#00F0FF',
    fontSize: 7.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  badgeRight: {
    backgroundColor: '#1A2232',
    borderWidth: 1,
    borderColor: '#2F3D57',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  itemCountText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  snippetText: {
    color: '#B8C2D1',
    fontSize: 9.5,
    fontFamily: 'monospace',
    marginTop: 3,
  },
  dateMetaText: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 7, 11, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 14,
  },
  modalSheet: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '85%',
    backgroundColor: '#0B0F17',
    borderWidth: 1.5,
    borderColor: '#243044',
    borderRadius: 12,
    padding: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1,
    borderBottomColor: '#1E2738',
    paddingBottom: 9,
    marginBottom: 9,
    gap: 8,
  },
  modalTitleCol: {
    flex: 1,
  },
  modalTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  modalSub: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  closeBtn: {
    borderWidth: 1.5,
    borderColor: '#2D374B',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    backgroundColor: '#131926',
  },
  closeBtnText: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  modalScroll: {
    maxHeight: 420,
  },
  modalList: {
    gap: 8,
  },
  notiEntryCard: {
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 8,
    padding: 9,
    gap: 4,
  },
  notiEntryHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  notiLabelText: {
    color: '#00F0FF',
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  notiDateText: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
  },
  notiSubj: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  notiBodyText: {
    color: '#D5DCE7',
    fontSize: 10,
    fontFamily: 'monospace',
    lineHeight: 14,
  },
  notiFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 3,
    flexWrap: 'wrap',
  },
  otpBtn: {
    borderWidth: 1,
    borderColor: '#00F0FF',
    backgroundColor: 'rgba(0, 240, 255, 0.12)',
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  otpBtnText: {
    color: '#00F0FF',
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  antiDelText: {
    color: COLORS.alert,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
});
