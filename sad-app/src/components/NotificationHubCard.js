import React, { useEffect, useRef, useState } from 'react';
import {
  Image,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import {
  USER_OWN_EMAIL,
  formatFullNotiDateTime,
  groupNotificationsByDay,
} from '../utils/commsParser';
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

const APP_RING_COLORS = {
  whatsapp: '#25D366',
  gmail: '#EA4335',
  messages: '#1A73E8',
};

function getMonogram(name) {
  const words = String(name || '')
    .replace(/[<>"'()]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function ContactAvatar({ avatarUri = '', name = '', appId = 'whatsapp', size = 42 }) {
  const ringColor = APP_RING_COLORS[appId] || '#F59E0B';
  const MiniIcon =
    appId === 'gmail' ? GmailSvg : appId === 'messages' ? MessagesSvg : WhatsAppSvg;
  const radius = size / 2;
  const gradId = `avGrad_${appId}`;

  return (
    <View
      style={[
        styles.avatarOuter,
        {
          width: size,
          height: size,
          borderRadius: radius,
          borderColor: ringColor,
          shadowColor: ringColor,
        },
      ]}
    >
      {avatarUri ? (
        <Image
          source={{ uri: avatarUri }}
          style={{
            width: size - 4,
            height: size - 4,
            borderRadius: (size - 4) / 2,
            backgroundColor: '#131823',
          }}
          resizeMode="cover"
        />
      ) : (
        <View
          style={{
            width: size - 4,
            height: size - 4,
            borderRadius: (size - 4) / 2,
            overflow: 'hidden',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Svg
            width={size - 4}
            height={size - 4}
            viewBox="0 0 40 40"
            style={StyleSheet.absoluteFill}
          >
            <Defs>
              <LinearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                <Stop offset="0%" stopColor="#262015" />
                <Stop offset="55%" stopColor="#171E2E" />
                <Stop offset="100%" stopColor="#102527" />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="40" height="40" rx="20" fill={`url(#${gradId})`} />
          </Svg>
          <Text style={styles.avatarInitials}>{getMonogram(name)}</Text>
        </View>
      )}
      <View style={styles.avatarMiniBadge}>
        <MiniIcon size={10} />
      </View>
    </View>
  );
}

const URL_SPLIT_RE = /(https?:\/\/[^\s<>()]+)/gi;

function renderLinkedEmailText(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return null;
  const parts = txt.split(URL_SPLIT_RE);
  return parts.map((part, i) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <Text
          key={`lnk_${i}`}
          style={styles.emailLinkText}
          onPress={() => Linking.openURL(part).catch(() => {})}
        >
          {part}
        </Text>
      );
    }
    return <Text key={`txt_${i}`}>{part}</Text>;
  });
}

function TreeMessageRow({
  item,
  isFirst,
  isLast,
  isGroup,
  isGmail,
  groupSenderEmail,
  compartmentTitle,
  gmailLoading,
  onFetchFullEmail,
  onCopyOtp,
}) {
  const [rowHeight, setRowHeight] = useState(isGmail ? 150 : 58);
  const midY = 22;
  const r = 12;
  const branchStartY = Math.max(0, midY - r);
  const msgText = String(item?.fullBody || item?.summary || item?.body || '').trim();
  const formattedTime =
    item?.dateTime || formatFullNotiDateTime(item?.sourceTimestamp || item?.timestamp) || item?.time || '--:--';
  const senderLabel = item?.sender || compartmentTitle || 'Gmail Sender';
  const senderAddr = item?.senderEmail || groupSenderEmail || '';
  const fromLine = senderAddr && senderAddr !== senderLabel ? `${senderLabel} <${senderAddr}>` : senderLabel;
  const toLine = item?.to || USER_OWN_EMAIL;
  const gmailSearchUrl = `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(
    item?.subject || senderAddr || senderLabel
  )}`;

  const branchD = `M 21 ${branchStartY} Q 21 ${midY} ${21 + r} ${midY} L 40 ${midY}`;
  const trunkEndY = isLast ? branchStartY : rowHeight + 8;

  return (
    <View
      style={styles.treeRowWrap}
      onLayout={(e) => {
        const h = Math.round(e.nativeEvent.layout.height || 58);
        if (h > 20 && Math.abs(h - rowHeight) > 2) setRowHeight(h);
      }}
    >
      <View style={styles.treeGutter} pointerEvents="none">
        <Svg
          width={42}
          height={rowHeight + 8}
          style={{ position: 'absolute', left: 0, top: isFirst ? -9 : 0 }}
        >
          {/* Continuous vertical trunk below avatar */}
          <Path
            d={`M 21 ${isFirst ? 0 : 0} L 21 ${trunkEndY + (isFirst ? 9 : 0)}`}
            stroke="rgba(245, 158, 11, 0.35)"
            strokeWidth={5}
            strokeLinecap="round"
            fill="none"
          />
          <Path
            d={`M 21 0 L 21 ${trunkEndY + (isFirst ? 9 : 0)}`}
            stroke="#F59E0B"
            strokeWidth={1.75}
            strokeLinecap="round"
            fill="none"
          />
          {/* Smooth rounded r=12 Bezier branch into message card */}
          <Path
            d={`M 21 ${branchStartY + (isFirst ? 9 : 0)} Q 21 ${midY + (isFirst ? 9 : 0)} ${21 + r} ${midY + (isFirst ? 9 : 0)} L 40 ${midY + (isFirst ? 9 : 0)}`}
            stroke="rgba(245, 158, 11, 0.35)"
            strokeWidth={5}
            strokeLinecap="round"
            fill="none"
          />
          <Path
            d={
              isFirst
                ? `M 21 ${branchStartY + 9} Q 21 ${midY + 9} ${21 + r} ${midY + 9} L 40 ${midY + 9}`
                : branchD
            }
            stroke="#F59E0B"
            strokeWidth={1.75}
            strokeLinecap="round"
            fill="none"
          />
          {/* Glowing Amber-Gold dot at left border of message box */}
          <Circle
            cx={40}
            cy={midY + (isFirst ? 9 : 0)}
            r={5}
            fill="rgba(245, 158, 11, 0.35)"
          />
          <Circle cx={40} cy={midY + (isFirst ? 9 : 0)} r={2.7} fill="#F59E0B" />
        </Svg>
      </View>

      <View style={styles.notiEntryCard}>
        {isGmail ? (
          <View style={styles.emailReaderCard}>
            <Text selectable style={styles.emailSubjectTitle}>
              {item?.subject || compartmentTitle || senderLabel}
            </Text>
            <View style={styles.emailMetaBox}>
              <Text numberOfLines={1} style={styles.emailMetaLine}>
                <Text style={styles.emailMetaKey}>From: </Text>
                {fromLine}
              </Text>
              <Text numberOfLines={1} style={styles.emailMetaLine}>
                <Text style={styles.emailMetaKey}>To: </Text>
                {toLine}
              </Text>
              <Text style={styles.emailMetaDate}>{formattedTime}</Text>
            </View>
            <ScrollView style={styles.emailBodyScroll} nestedScrollEnabled>
              <Text selectable style={styles.emailBodyText}>
                {renderLinkedEmailText(msgText)}
              </Text>
            </ScrollView>
            <View style={styles.emailActionRow}>
              {Boolean(onFetchFullEmail) && (
                <TouchableOpacity
                  activeOpacity={0.85}
                  disabled={gmailLoading}
                  onPress={() =>
                    onFetchFullEmail({
                      compartmentTitle,
                      sender: senderLabel,
                      senderEmail: senderAddr,
                      subject: item?.subject || '',
                      itemId: item?.id || '',
                    })
                  }
                  style={styles.emailLoadBtn}
                >
                  <Text style={styles.emailLoadBtnText}>
                    {gmailLoading
                      ? '[LOADING FULL EMAIL...]'
                      : item?.imapSynced
                      ? '[REFRESH FULL EMAIL]'
                      : '[LOAD FULL EMAIL]'}
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => Linking.openURL(gmailSearchUrl).catch(() => {})}
                style={styles.emailOpenBtn}
              >
                <Text style={styles.emailOpenBtnText}>[OPEN IN GMAIL]</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={styles.notiRowSplit}>
            <Text style={styles.notiBodyText}>
              {isGroup ? (
                <>
                  <Text style={styles.groupSenderPrefix}>{item?.sender || 'Member'}: </Text>
                  {msgText}
                </>
              ) : (
                msgText
              )}
            </Text>
            <Text style={styles.notiDateText}>{formattedTime}</Text>
          </View>
        )}

        {(Boolean(item?.otp) || Boolean(item?.deletedOnPhone)) && (
          <View style={styles.notiFooter}>
            {Boolean(item?.otp) && (
              <TouchableOpacity
                onPress={() => onCopyOtp(item.otp)}
                style={styles.otpBtn}
              >
                <Text style={styles.otpBtnText}>[COPY OTP: {item.otp}]</Text>
              </TouchableOpacity>
            )}
            {Boolean(item?.deletedOnPhone) && (
              <Text style={styles.antiDelText}>DELETED ON PHONE • SAVED</Text>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

export default function NotificationHubCard({
  notiGroups = {},
  onClearAll,
  onFetchFullEmail,
  gmailFetchStatus = { loading: false, error: '' },
  pcConnected = false,
}) {
  const [activeApp, setActiveApp] = useState('whatsapp');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedTitle, setSelectedTitle] = useState(null);
  const modalScrollRef = useRef(null);
  const autoFetchedKeyRef = useRef('');

  const countFor = (appId) => {
    const bucket = notiGroups?.[appId] || {};
    return Object.values(bucket).reduce(
      (acc, g) => acc + (Array.isArray(g?.items) ? g.items.length : 0),
      0
    );
  };

  const totalCount =
    countFor('whatsapp') + countFor('gmail') + countFor('messages');

  const activeBucket = notiGroups?.[activeApp] || {};
  const selectedGroup = selectedTitle ? activeBucket[selectedTitle] || null : null;

  useEffect(() => {
    if (!selectedGroup) {
      autoFetchedKeyRef.current = '';
      return;
    }
    const t = setTimeout(() => {
      modalScrollRef.current?.scrollToEnd({ animated: false });
    }, 60);

    if (activeApp === 'gmail' && pcConnected && onFetchFullEmail) {
      const latestItem = Array.isArray(selectedGroup.items) ? selectedGroup.items[0] : null;
      const fetchKey = `${selectedGroup.compartmentTitle}|${latestItem?.id || ''}`;
      if (latestItem && !latestItem.imapSynced && autoFetchedKeyRef.current !== fetchKey) {
        autoFetchedKeyRef.current = fetchKey;
        onFetchFullEmail({
          compartmentTitle: selectedGroup.compartmentTitle,
          sender: latestItem.sender || selectedGroup.compartmentTitle,
          senderEmail: latestItem.senderEmail || selectedGroup.senderEmail || '',
          subject: latestItem.subject || '',
          itemId: latestItem.id || '',
        });
      }
    }
    return () => clearTimeout(t);
  }, [selectedGroup, selectedGroup?.items?.length, activeApp, pcConnected, onFetchFullEmail]);

  if (totalCount === 0) return null;

  const groupsList = Object.values(activeBucket).sort((a, b) => {
    const tA = Number(a?.items?.[0]?.timestamp) || 0;
    const tB = Number(b?.items?.[0]?.timestamp) || 0;
    return tB - tA;
  });
  const dayCompartments = selectedGroup ? groupNotificationsByDay(selectedGroup.items || []) : [];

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
                    <View style={styles.groupRowInner}>
                      <ContactAvatar
                        avatarUri={g.avatarUri || latest.avatarUri || ''}
                        name={g.compartmentTitle}
                        appId={activeApp}
                        size={42}
                      />
                      <View style={styles.groupContentCol}>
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
                        <Text numberOfLines={activeApp === 'gmail' ? 3 : 1} style={styles.snippetText}>
                          {snippet}
                        </Text>
                        <Text style={styles.dateMetaText}>
                          {latest.dateTime || formatFullNotiDateTime(latest.timestamp) || latest.time || 'NOW'}
                        </Text>
                      </View>
                    </View>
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
              <ContactAvatar
                avatarUri={selectedGroup?.avatarUri || selectedGroup?.items?.[0]?.avatarUri || ''}
                name={selectedGroup?.compartmentTitle || 'Thread'}
                appId={activeApp}
                size={42}
              />
              <View style={styles.modalTitleCol}>
                <Text numberOfLines={1} style={styles.modalTitle}>
                  {selectedGroup?.compartmentTitle || 'Thread'}
                </Text>
                <Text style={styles.modalSub}>
                  {selectedGroup?.isGroup
                    ? 'GROUP CHAT THREAD'
                    : selectedGroup?.senderEmail || `${selectedGroup?.items?.length || 0} MESSAGES`}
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

            {activeApp === 'gmail' && Boolean(gmailFetchStatus?.error) && (
              <Text style={styles.gmailErrBanner}>{gmailFetchStatus.error}</Text>
            )}

            <ScrollView
              ref={modalScrollRef}
              onContentSizeChange={() => modalScrollRef.current?.scrollToEnd({ animated: false })}
              style={styles.modalScroll}
              contentContainerStyle={styles.modalList}
            >
              {dayCompartments.map((dayGroup) => (
                <View key={dayGroup.dayKey} style={styles.dayCompartment}>
                  <View style={styles.dayHeaderRow}>
                    <View style={styles.dayHeaderLeft}>
                      <View style={styles.dayHeaderDot} />
                      <Text style={styles.dayHeaderTitle}>{dayGroup.dayLabel}</Text>
                    </View>
                    <View style={styles.dayCountPill}>
                      <Text style={styles.dayCountPillText}>
                        {dayGroup.items.length}{' '}
                        {dayGroup.items.length === 1 ? 'Message' : 'Messages'}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.dayMessagesWrap}>
                    {dayGroup.items.map((it, idx, arr) => (
                      <TreeMessageRow
                        key={it.id || `n_${dayGroup.dayKey}_${idx}`}
                        item={it}
                        isFirst={idx === 0}
                        isLast={idx === arr.length - 1}
                        isGroup={Boolean(selectedGroup?.isGroup)}
                        isGmail={activeApp === 'gmail'}
                        groupSenderEmail={selectedGroup?.senderEmail || ''}
                        compartmentTitle={selectedGroup?.compartmentTitle || ''}
                        gmailLoading={Boolean(gmailFetchStatus?.loading)}
                        onFetchFullEmail={onFetchFullEmail}
                        onCopyOtp={handleCopyOtp}
                      />
                    ))}
                  </View>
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
    paddingVertical: 8,
  },
  groupRowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  groupContentCol: {
    flex: 1,
  },
  avatarOuter: {
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#111622',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.55,
    shadowRadius: 6,
    elevation: 4,
    position: 'relative',
  },
  avatarInitials: {
    color: '#F59E0B',
    fontSize: 13.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  avatarMiniBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#05070B',
    borderWidth: 1,
    borderColor: '#243044',
    alignItems: 'center',
    justifyContent: 'center',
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
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#1E2738',
    paddingBottom: 9,
    marginBottom: 9,
    gap: 10,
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
    gap: 12,
    paddingTop: 2,
    paddingBottom: 6,
  },
  dayCompartment: {
    gap: 8,
  },
  dayHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#121826',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.36)',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  dayHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  dayHeaderDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#F59E0B',
  },
  dayHeaderTitle: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  dayCountPill: {
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.48)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  dayCountPillText: {
    color: '#F59E0B',
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  dayMessagesWrap: {
    gap: 8,
  },
  treeRowWrap: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  treeGutter: {
    width: 42,
    position: 'relative',
  },
  notiEntryCard: {
    flex: 1,
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.32)',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  notiRowSplit: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  groupSenderPrefix: {
    color: '#F59E0B',
    fontWeight: '900',
  },
  notiDateText: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    textAlign: 'right',
    flexShrink: 0,
    paddingTop: 1,
  },
  notiSubj: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  notiBodyText: {
    flex: 1,
    color: '#E6E8EC',
    fontSize: 10,
    fontFamily: 'monospace',
    lineHeight: 14.5,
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
  gmailErrBanner: {
    color: COLORS.amber,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    fontSize: 9.5,
    fontFamily: 'monospace',
    marginBottom: 8,
  },
  emailReaderCard: {
    gap: 6,
  },
  emailSubjectTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '900',
    lineHeight: 21,
  },
  emailMetaBox: {
    backgroundColor: '#0B0F17',
    borderWidth: 1,
    borderColor: '#1E2738',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 2,
  },
  emailMetaLine: {
    color: '#C9D1DC',
    fontSize: 10,
    fontFamily: 'monospace',
  },
  emailMetaKey: {
    color: '#F59E0B',
    fontWeight: '900',
  },
  emailMetaDate: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  emailBodyScroll: {
    maxHeight: 220,
    backgroundColor: '#0B0F17',
    borderWidth: 1,
    borderColor: '#1E2738',
    borderRadius: 6,
    padding: 8,
  },
  emailBodyText: {
    color: '#E6E8EC',
    fontSize: 11,
    lineHeight: 17,
  },
  emailLinkText: {
    color: '#38BDF8',
    textDecorationLine: 'underline',
  },
  emailActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  emailLoadBtn: {
    borderWidth: 1,
    borderColor: '#F59E0B',
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  emailLoadBtnText: {
    color: '#F59E0B',
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  emailOpenBtn: {
    borderWidth: 1,
    borderColor: '#EA4335',
    backgroundColor: 'rgba(234, 67, 53, 0.14)',
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  emailOpenBtnText: {
    color: '#FCA5A5',
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
});
