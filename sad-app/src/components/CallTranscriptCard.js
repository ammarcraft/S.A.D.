import React, { useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { COLORS } from '../constants/theme';
import { TacticalBlock } from './TacticalBlock';
import ContactDetailModal from './ContactDetailModal';

/**
 * Clean Dark-Glassmorphic (#0B0F17) Live Call HUD + Grouped Contact Calls Drawer:
 * - Minimal top-level layout with no channel pill clutter on feed cards
 * - Groups call logs, transcripts, and summaries by contact identity
 * - Tapping any contact opens ContactDetailModal with clean SIM & WHATSAPP tabs
 */
function formatCallerDisplay(item) {
  if (!item) return { title: '', subtitle: '' };
  const num = String(item.number || item.phoneNumber || '').trim();
  const saved = String(item.savedName || item.callerName || '').trim();
  const reg = String(item.registeredName || '').trim();
  if (!item.isUnsaved && saved) {
    return {
      title: saved,
      subtitle: num && num !== saved ? num : reg && reg !== saved ? `Registered: ${reg}` : '',
    };
  }
  const primaryNumber = num || saved || 'Private Number';
  return {
    title: primaryNumber,
    subtitle: reg && reg !== primaryNumber ? `Registered: ${reg}` : '',
  };
}

function CallTranscriptCard({
  callSession,
  lastCallSummaryRecord,
  callContacts = [],
  activeSpeaker = 'CALLER',
  recapListening = false,
  onToggleSpeaker,
  onAddNoteTurn,
  onFinalizeCall,
  onDismissSummary,
  onSaveCallerName,
  onClearAll,
  onToggleSpeakRecap,
  onAddPostCallSummary,
}) {
  const [noteInput, setNoteInput] = useState('');
  const [summaryDraft, setSummaryDraft] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [selectedContactKey, setSelectedContactKey] = useState(null);
  const [inlineDrafts, setInlineDrafts] = useState({});

  const isLive = Boolean(callSession?.active);
  const record = isLive ? callSession : lastCallSummaryRecord;
  const contacts = Array.isArray(callContacts) ? callContacts : [];

  if (!record && contacts.length === 0) return null;

  const selectedContact = selectedContactKey
    ? contacts.find((c) => c.key === selectedContactKey) || null
    : null;

  const displayInfo = formatCallerDisplay(record);
  const callerName = displayInfo.title;
  const regLine = displayInfo.subtitle;
  const turns = record
    ? Array.isArray(record.callChat)
      ? record.callChat
      : Array.isArray(record.turns)
      ? record.turns
      : []
    : [];
  const summary = record?.callSummary || null;
  const callStateLabel = record
    ? isLive
      ? record.callState === 'RINGING'
        ? 'RINGING'
        : 'LIVE'
      : `ENDED // ${record.callState || 'IDLE'}`
    : '';

  const handleSubmitNote = () => {
    const clean = noteInput.trim();
    if (!clean || !onAddNoteTurn) return;
    Haptics.selectionAsync().catch(() => {});
    onAddNoteTurn(activeSpeaker, clean);
    setNoteInput('');
  };

  const handleSubmitPostSummary = () => {
    const clean = String(summaryDraft || '').trim();
    if (!clean || !onAddPostCallSummary) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onAddPostCallSummary(clean);
    setSummaryDraft('');
  };

  const handleInlineSave = (contact) => {
    const draft = String(inlineDrafts[contact.key] || '').trim();
    if (!draft || !onSaveCallerName) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    onSaveCallerName(contact.key, contact.number || '', draft);
    setInlineDrafts((prev) => {
      const next = { ...prev };
      delete next[contact.key];
      return next;
    });
  };

  return (
    <View style={styles.container}>
      {Boolean(record) && (
        <TacticalBlock
          borderColor={isLive ? '#00F0FF' : '#243044'}
          backgroundColor="#0B0F17"
          padding={10}
          style={styles.cardWrap}
        >
          <View style={styles.topRow}>
            <View style={styles.titleCol}>
              <Text numberOfLines={1} style={styles.headerTitle}>
                [+] {callerName}
              </Text>
              <Text numberOfLines={1} style={styles.headerSub}>
                {callStateLabel}
                {regLine ? ` • ${regLine}` : ''}
                {` • ${record.duration || '00m 00s'}`}
              </Text>
            </View>
            {!isLive && onDismissSummary ? (
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  onDismissSummary();
                }}
                style={styles.closeBtn}
              >
                <Text style={styles.closeBtnText}>[X]</Text>
              </TouchableOpacity>
            ) : (
              onFinalizeCall && (
                <TouchableOpacity
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    onFinalizeCall();
                  }}
                  style={styles.endBtn}
                >
                  <Text style={styles.endBtnText}>[END & SUM]</Text>
                </TouchableOpacity>
              )
            )}
          </View>

          {isLive && (
            <View style={styles.hintBanner}>
              <Text style={styles.hintText}>
                TIP: Enable Speakerphone for 2-way mic pickup & Live Caption
              </Text>
            </View>
          )}

          <ScrollView
            style={styles.chatScroll}
            contentContainerStyle={styles.chatContent}
            nestedScrollEnabled
          >
            {turns.length === 0 ? (
              <Text style={styles.emptyChat}>
                {isLive
                  ? 'Listening via Live Caption & mic turns. Tap toggle or type below to log turns...'
                  : 'No speech turns logged during this call.'}
              </Text>
            ) : (
              turns.map((turn, idx) => {
                const isMe =
                  turn.sender === 'ME' ||
                  String(turn.speaker || '').toUpperCase() === 'YOU' ||
                  String(turn.speaker || '').toLowerCase() === 'ammar';
                return (
                  <View
                    key={turn.id || `turn_${idx}`}
                    style={[styles.bubbleRow, isMe ? styles.rowRight : styles.rowLeft]}
                  >
                    <View style={[styles.bubble, isMe ? styles.bubbleMe : styles.bubbleCaller]}>
                      <Text style={[styles.bubbleLabel, { color: isMe ? '#34D399' : COLORS.amber }]}>
                        {isMe ? 'YOU' : callerName.toUpperCase()}
                      </Text>
                      <Text style={styles.bubbleText}>{turn.text}</Text>
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>

          {isLive && (
            <View style={styles.inputBar}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  if (onToggleSpeaker) onToggleSpeaker();
                }}
                style={[
                  styles.speakerToggleBtn,
                  activeSpeaker === 'ME' ? styles.speakerMe : styles.speakerCaller,
                ]}
              >
                <Text
                  style={[
                    styles.speakerToggleText,
                    { color: activeSpeaker === 'ME' ? '#34D399' : COLORS.amber },
                  ]}
                >
                  {activeSpeaker === 'ME' ? '[YOU ->]' : '[CALLER <-]'}
                </Text>
              </TouchableOpacity>

              <TextInput
                value={noteInput}
                onChangeText={setNoteInput}
                onSubmitEditing={handleSubmitNote}
                placeholder={
                  activeSpeaker === 'ME' ? 'Add what you said...' : `Add what ${callerName} said...`
                }
                placeholderTextColor={COLORS.textSecondary}
                style={styles.noteInput}
              />

              <TouchableOpacity activeOpacity={0.8} onPress={handleSubmitNote} style={styles.sendBtn}>
                <Text style={styles.sendBtnText}>[LOG]</Text>
              </TouchableOpacity>
            </View>
          )}

          {!isLive && turns.length === 0 && (Boolean(onToggleSpeakRecap) || Boolean(onAddPostCallSummary)) && (
            <View style={styles.recapFallbackWrap}>
              {Boolean(onToggleSpeakRecap) && (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={() => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                    onToggleSpeakRecap();
                  }}
                  style={[
                    styles.speakRecapBtn,
                    recapListening && styles.speakRecapBtnActive,
                  ]}
                >
                  <Text
                    style={[
                      styles.speakRecapText,
                      recapListening && { color: COLORS.emerald },
                    ]}
                  >
                    {recapListening ? '[LISTENING RECAP... TAP DONE]' : '[SPEAK TEXT RECAP]'}
                  </Text>
                </TouchableOpacity>
              )}

              {Boolean(onAddPostCallSummary) && (
                <View style={styles.postSummaryRow}>
                  <TextInput
                    value={summaryDraft}
                    onChangeText={setSummaryDraft}
                    onSubmitEditing={handleSubmitPostSummary}
                    placeholder="+ Add Summary (text only, zero audio)..."
                    placeholderTextColor={COLORS.textSecondary}
                    style={styles.noteInput}
                  />
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={handleSubmitPostSummary}
                    style={styles.sendBtn}
                  >
                    <Text style={styles.sendBtnText}>[+ ADD]</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}

          {summary && (summary.tldr || (summary.highlights && summary.highlights.length > 0)) && (
            <View style={styles.summaryBox}>
              <Text style={styles.summaryHeading}>[+] CALL SUMMARY // TL;DR</Text>
              {Boolean(summary.tldr) && <Text style={styles.summaryTldr}>{summary.tldr}</Text>}
              {Array.isArray(summary.highlights) &&
                summary.highlights.map((item, idx) => (
                  <Text key={`hl_${idx}`} style={styles.summaryBullet}>
                    • {item}
                  </Text>
                ))}
            </View>
          )}
        </TacticalBlock>
      )}

      {contacts.length > 0 && (
        <TacticalBlock
          borderColor="#243044"
          backgroundColor="#0B0F17"
          padding={10}
          style={styles.cardWrap}
        >
          <View style={styles.drawerHead}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setDrawerOpen((v) => !v);
              }}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
            >
              <Text style={styles.drawerTitle}>
                [+] CALLS ({contacts.length})
              </Text>
              <Text style={styles.drawerToggle}>
                {drawerOpen ? '[HIDE]' : '[OPEN]'}
              </Text>
            </TouchableOpacity>
            {Boolean(onClearAll) && (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
                  setSelectedContactKey(null);
                  onClearAll();
                }}
                style={styles.clearAllBtn}
              >
                <Text style={styles.clearAllBtnText}>[CLEAR ALL]</Text>
              </TouchableOpacity>
            )}
          </View>

          {drawerOpen && (
            <ScrollView
              style={styles.contactsScroll}
              contentContainerStyle={styles.contactsList}
              nestedScrollEnabled
            >
              {contacts.map((c) => {
                const logs = Array.isArray(c.logs) ? c.logs : [];
                const rowDisplay = formatCallerDisplay(c);
                const tsLabel = c.lastCallTime || logs[0]?.time || '--:--';
                const countLabel = `${logs.length} ${logs.length === 1 ? 'CALL' : 'CALLS'}`;
                return (
                  <TouchableOpacity
                    key={c.key}
                    activeOpacity={0.8}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setSelectedContactKey(c.key);
                    }}
                    style={styles.contactRow}
                  >
                    <View style={styles.contactRowTop}>
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={styles.contactRowName}>
                          {rowDisplay.title}
                        </Text>
                        {Boolean(rowDisplay.subtitle) && (
                          <Text numberOfLines={1} style={styles.contactRowSub}>
                            {rowDisplay.subtitle}
                          </Text>
                        )}
                      </View>
                      <Text style={styles.contactRowMeta}>
                        {tsLabel} • {countLabel}
                      </Text>
                    </View>

                    {Boolean(c.isUnsaved) && (
                      <View style={styles.inlineSaveRow}>
                        <TextInput
                          value={inlineDrafts[c.key] || ''}
                          onChangeText={(txt) =>
                            setInlineDrafts((prev) => ({ ...prev, [c.key]: txt }))
                          }
                          onSubmitEditing={() => handleInlineSave(c)}
                          placeholder="Save caller name..."
                          placeholderTextColor={COLORS.textSecondary}
                          style={styles.inlineInput}
                        />
                        <TouchableOpacity
                          activeOpacity={0.8}
                          onPress={() => handleInlineSave(c)}
                          style={styles.inlineSaveBtn}
                        >
                          <Text style={styles.inlineSaveBtnText}>[SAVE NAME]</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}
        </TacticalBlock>
      )}

      <ContactDetailModal
        visible={Boolean(selectedContact)}
        contact={selectedContact}
        onClose={() => setSelectedContactKey(null)}
        onSaveCallerName={onSaveCallerName}
      />
    </View>
  );
}

export default React.memo(CallTranscriptCard);

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  cardWrap: {
    width: '94%',
    alignSelf: 'center',
    marginTop: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 6,
  },
  titleCol: {
    flex: 1,
  },
  headerTitle: {
    color: COLORS.textPrimary,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  headerSub: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  closeBtn: {
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    backgroundColor: '#131926',
  },
  closeBtnText: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  endBtn: {
    borderWidth: 1.5,
    borderColor: COLORS.alert,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    backgroundColor: 'rgba(229, 115, 115, 0.14)',
  },
  endBtnText: {
    color: COLORS.alert,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  hintBanner: {
    backgroundColor: COLORS.amberSoft,
    borderWidth: 1,
    borderColor: COLORS.amber,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    marginBottom: 6,
  },
  hintText: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '800',
  },
  chatScroll: {
    maxHeight: 135,
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 6,
    padding: 7,
  },
  chatContent: {
    gap: 6,
  },
  emptyChat: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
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
    maxWidth: '82%',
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
  bubbleLabel: {
    fontSize: 7.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    marginBottom: 2,
  },
  bubbleText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    lineHeight: 13,
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 7,
  },
  speakerToggleBtn: {
    borderWidth: 1.5,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  speakerMe: {
    borderColor: '#34D399',
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
  },
  speakerCaller: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  speakerToggleText: {
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  noteInput: {
    flex: 1,
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 5,
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  sendBtn: {
    backgroundColor: 'rgba(0, 240, 255, 0.12)',
    borderWidth: 1,
    borderColor: '#00F0FF',
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  sendBtnText: {
    color: '#00F0FF',
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  summaryBox: {
    marginTop: 7,
    backgroundColor: 'rgba(0, 240, 255, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(0, 240, 255, 0.45)',
    borderRadius: 6,
    padding: 7,
    gap: 3,
  },
  summaryHeading: {
    color: '#00F0FF',
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  summaryTldr: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    lineHeight: 13,
    fontWeight: '700',
  },
  summaryBullet: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    lineHeight: 12,
  },
  drawerHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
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
  drawerTitle: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  drawerToggle: {
    color: '#00F0FF',
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  contactsScroll: {
    maxHeight: 175,
    marginTop: 8,
  },
  contactsList: {
    gap: 6,
  },
  contactRow: {
    backgroundColor: '#111622',
    borderWidth: 1,
    borderColor: '#243044',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  contactRowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  contactRowName: {
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  contactRowSub: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    marginTop: 1,
  },
  recapFallbackWrap: {
    marginTop: 8,
    gap: 6,
  },
  speakRecapBtn: {
    borderWidth: 1,
    borderColor: '#00F0FF',
    backgroundColor: 'rgba(0, 240, 255, 0.08)',
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 6,
    alignItems: 'center',
  },
  speakRecapBtnActive: {
    borderColor: COLORS.emerald,
    backgroundColor: 'rgba(52, 211, 153, 0.14)',
  },
  speakRecapText: {
    color: '#00F0FF',
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  postSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  contactRowMeta: {
    color: COLORS.textSecondary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  inlineSaveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  inlineInput: {
    flex: 1,
    backgroundColor: '#0B0F17',
    borderWidth: 1,
    borderColor: '#29354B',
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  inlineSaveBtn: {
    borderWidth: 1,
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 5,
  },
  inlineSaveBtnText: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
});
