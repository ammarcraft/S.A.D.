import React, { useEffect, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';

/**
 * Dark glassmorphic (#0B0F17) Contact Detail Modal with clean SIM & WHATSAPP tabs:
 * - Header: Contact Name, phone number / registered Caller ID, and inline [SAVE NAME] if unsaved
 * - 2-tab switcher: SIM (cyan #00F0FF active) and WHATSAPP (emerald #25D366 active)
 * - Channel-filtered call sessions with two-way chat bubbles & TL;DR call summaries
 */
export default function ContactDetailModal({
  visible,
  contact,
  onClose,
  onSaveCallerName,
}) {
  const logs = Array.isArray(contact?.logs) ? contact.logs : [];
  const simLogs = logs.filter((l) => l.callSource !== 'WHATSAPP_CALL');
  const waLogs = logs.filter((l) => l.callSource === 'WHATSAPP_CALL');

  const mostRecentChannel =
    logs[0]?.callSource === 'WHATSAPP_CALL' ? 'WHATSAPP' : 'SIM';

  const [activeTab, setActiveTab] = useState(mostRecentChannel);
  const [nameDraft, setNameDraft] = useState('');

  useEffect(() => {
    if (!visible || !contact) return;
    const latest = (Array.isArray(contact.logs) ? contact.logs : [])[0];
    setActiveTab(latest?.callSource === 'WHATSAPP_CALL' ? 'WHATSAPP' : 'SIM');
    setNameDraft('');
  }, [visible, contact?.key]);

  if (!contact) return null;

  const displayedLogs = activeTab === 'WHATSAPP' ? waLogs : simLogs;
  const savedLabel = String(contact.savedName || contact.callerName || '').trim();
  const numLabel = String(contact.number || '').trim();
  const regName = String(contact.registeredName || '').trim();
  const callerName = !contact.isUnsaved && savedLabel
    ? savedLabel
    : numLabel || savedLabel || 'Private Number';
  const regLine = !contact.isUnsaved && savedLabel
    ? (numLabel && numLabel !== savedLabel ? numLabel : regName && regName !== savedLabel ? `Registered: ${regName}` : '')
    : (regName && regName !== callerName ? `Registered: ${regName}` : '');

  const handleSaveName = () => {
    const clean = nameDraft.trim();
    if (!clean || !onSaveCallerName) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onSaveCallerName(contact.key, contact.number || '', clean);
    setNameDraft('');
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          {/* Header */}
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <Text numberOfLines={1} style={styles.contactName}>
                {callerName}
              </Text>
              {Boolean(regLine) && (
                <Text numberOfLines={1} style={styles.contactSub}>
                  {regLine}
                </Text>
              )}
            </View>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onClose();
              }}
              style={styles.closeBtn}
            >
              <Text style={styles.closeBtnText}>[X]</Text>
            </TouchableOpacity>
          </View>

          {/* Inline [SAVE NAME] Editor when unsaved */}
          {Boolean(contact.isUnsaved) && (
            <View style={styles.saveBar}>
              <TextInput
                value={nameDraft}
                onChangeText={setNameDraft}
                onSubmitEditing={handleSaveName}
                placeholder="Label unsaved number..."
                placeholderTextColor={COLORS.textSecondary}
                style={styles.saveInput}
              />
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleSaveName}
                style={styles.saveBtn}
              >
                <Text style={styles.saveBtnText}>[SAVE NAME]</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* Clean 2-Tab Segmented Switcher: SIM & WHATSAPP */}
          <View style={styles.tabRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setActiveTab('SIM');
              }}
              style={[styles.tabBtn, activeTab === 'SIM' && styles.tabSimActive]}
            >
              <Text
                style={[
                  styles.tabText,
                  activeTab === 'SIM' && { color: '#00F0FF' },
                ]}
              >
                SIM ({simLogs.length})
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setActiveTab('WHATSAPP');
              }}
              style={[styles.tabBtn, activeTab === 'WHATSAPP' && styles.tabWaActive]}
            >
              <Text
                style={[
                  styles.tabText,
                  activeTab === 'WHATSAPP' && { color: '#25D366' },
                ]}
              >
                WHATSAPP ({waLogs.length})
              </Text>
            </TouchableOpacity>
          </View>

          {/* Channel-Filtered Sessions */}
          <ScrollView
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
          >
            {displayedLogs.length === 0 ? (
              <Text style={styles.emptyText}>
                No {activeTab} calls recorded for {callerName}.
              </Text>
            ) : (
              displayedLogs.map((sess, idx) => {
                const turns = Array.isArray(sess.callChat) ? sess.callChat : [];
                const sum = sess.callSummary || null;
                const callDir = String(sess.callType || '').toUpperCase();
                const mediaSubtle =
                  activeTab === 'WHATSAPP'
                    ? ` • ${sess.callMedia === 'VIDEO' ? 'Video' : 'Voice'}`
                    : '';
                return (
                  <View
                    key={sess.id || sess.callId || `sess_${idx}`}
                    style={styles.sessionCard}
                  >
                    <View style={styles.sessionHead}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, flexWrap: 'wrap' }}>
                        <Text style={styles.sessionMeta}>
                          {sess.time || '--:--'}
                          {mediaSubtle} • {sess.callState || 'IDLE'}
                        </Text>
                        {Boolean(callDir) && (
                          <View
                            style={{
                              borderWidth: 1,
                              borderRadius: 4,
                              paddingHorizontal: 5,
                              paddingVertical: 1,
                              borderColor:
                                callDir === 'OUTGOING'
                                  ? '#00F0FF'
                                  : callDir === 'MISSED'
                                  ? '#E57373'
                                  : '#34D399',
                              backgroundColor:
                                callDir === 'OUTGOING'
                                  ? 'rgba(0,240,255,0.12)'
                                  : callDir === 'MISSED'
                                  ? 'rgba(229,115,115,0.12)'
                                  : 'rgba(52,211,153,0.12)',
                            }}
                          >
                            <Text
                              style={{
                                fontSize: 7.5,
                                fontFamily: 'monospace',
                                fontWeight: '900',
                                color:
                                  callDir === 'OUTGOING'
                                    ? '#00F0FF'
                                    : callDir === 'MISSED'
                                    ? '#E57373'
                                    : '#34D399',
                              }}
                            >
                              {callDir}
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text
                        style={[
                          styles.sessionDuration,
                          { color: activeTab === 'WHATSAPP' ? '#25D366' : '#00F0FF' },
                        ]}
                      >
                        {sess.duration || '00m 00s'}
                      </Text>
                    </View>

                    {turns.length === 0 ? (
                      <Text style={styles.noTranscriptText}>
                        No speech transcript captured for this call.
                      </Text>
                    ) : (
                      <View style={styles.bubblesWrap}>
                        {turns.map((t, tIdx) => {
                          const isMe =
                            t.sender === 'ME' ||
                            String(t.speaker || '').toUpperCase() === 'YOU' ||
                            String(t.speaker || '').toLowerCase() === 'ammar';
                          return (
                            <View
                              key={t.id || `b_${tIdx}`}
                              style={[
                                styles.bubbleRow,
                                isMe ? styles.rowRight : styles.rowLeft,
                              ]}
                            >
                              <View
                                style={[
                                  styles.bubble,
                                  isMe ? styles.bubbleMe : styles.bubbleCaller,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.bubbleSender,
                                    { color: isMe ? '#34D399' : COLORS.amber },
                                  ]}
                                >
                                  {isMe ? 'YOU' : callerName.toUpperCase()}
                                </Text>
                                <Text style={styles.bubbleText}>{t.text}</Text>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    )}

                    {sum && (sum.tldr || (sum.highlights && sum.highlights.length > 0)) && (
                      <View style={styles.summaryBox}>
                        <Text style={styles.summaryTitle}>CALL SUMMARY // TL;DR</Text>
                        {Boolean(sum.tldr) && (
                          <Text style={styles.summaryTldr}>{sum.tldr}</Text>
                        )}
                        {Array.isArray(sum.highlights) &&
                          sum.highlights.map((hl, hIdx) => (
                            <Text key={`h_${hIdx}`} style={styles.summaryHighlight}>
                              • {hl}
                            </Text>
                          ))}
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(5, 7, 11, 0.84)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 14,
  },
  sheet: {
    width: '100%',
    maxWidth: 460,
    maxHeight: '86%',
    backgroundColor: '#0B0F17',
    borderWidth: 1.5,
    borderColor: '#243044',
    borderRadius: 12,
    padding: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#1E2738',
    paddingBottom: 9,
  },
  headerLeft: {
    flex: 1,
  },
  contactName: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  contactSub: {
    color: COLORS.textSecondary,
    fontSize: 10,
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
  saveBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 9,
  },
  saveInput: {
    flex: 1,
    backgroundColor: '#121824',
    borderWidth: 1,
    borderColor: '#29354B',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
  },
  saveBtn: {
    borderWidth: 1.5,
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  saveBtnText: {
    color: COLORS.amber,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  tabRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
    marginBottom: 10,
  },
  tabBtn: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: '#243044',
    backgroundColor: '#111622',
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  tabSimActive: {
    borderColor: '#00F0FF',
    backgroundColor: 'rgba(0, 240, 255, 0.14)',
  },
  tabWaActive: {
    borderColor: '#25D366',
    backgroundColor: 'rgba(37, 211, 102, 0.14)',
  },
  tabText: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  bodyScroll: {
    flexGrow: 0,
    maxHeight: 420,
  },
  bodyContent: {
    gap: 9,
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    textAlign: 'center',
    paddingVertical: 20,
  },
  sessionCard: {
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 8,
    padding: 9,
  },
  sessionHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  sessionMeta: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  sessionDuration: {
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  noTranscriptText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontStyle: 'italic',
  },
  bubblesWrap: {
    gap: 6,
  },
  bubbleRow: {
    flexDirection: 'row',
    width: '100%',
  },
  rowRight: {
    justifyContent: 'flex-end',
  },
  rowLeft: {
    justifyContent: 'flex-start',
  },
  bubble: {
    maxWidth: '84%',
    borderRadius: 7,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  bubbleMe: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: '#34D399',
    borderBottomRightRadius: 2,
  },
  bubbleCaller: {
    backgroundColor: '#171E2C',
    borderColor: COLORS.amber,
    borderBottomLeftRadius: 2,
  },
  bubbleSender: {
    fontSize: 7.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    marginBottom: 2,
  },
  bubbleText: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    lineHeight: 14,
  },
  summaryBox: {
    marginTop: 8,
    backgroundColor: 'rgba(0, 240, 255, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(0, 240, 255, 0.45)',
    borderRadius: 6,
    padding: 7,
    gap: 3,
  },
  summaryTitle: {
    color: '#00F0FF',
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  summaryTldr: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    lineHeight: 13,
  },
  summaryHighlight: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    lineHeight: 12,
  },
});
