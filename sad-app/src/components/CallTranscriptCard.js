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

/**
 * Two-Way Chat-Bubble Call Transcript & Call Summary HUD Card:
 * - Right-aligned cyan/emerald bubbles -> sender === 'ME' ('YOU')
 * - Left-aligned dark/amber bubbles -> sender === 'CALLER' (caller name)
 * - Speaker toggle [ME ->] / [CALLER <-], speakerphone hint, note input & TL;DR + bullet highlights
 */
function CallTranscriptCard({
  callSession,
  lastCallSummaryRecord,
  activeSpeaker = 'CALLER',
  onToggleSpeaker,
  onAddNoteTurn,
  onFinalizeCall,
  onDismissSummary,
}) {
  const [noteInput, setNoteInput] = useState('');

  const isLive = Boolean(callSession?.active);
  const record = isLive ? callSession : lastCallSummaryRecord;
  if (!record) return null;

  const callerName = record.savedName || record.number || 'Unsaved Caller';
  const isWhatsAppCall = record.callSource === 'WHATSAPP_CALL';
  const mediaLabel = record.callMedia === 'VIDEO' ? 'VIDEO' : 'VOICE';
  const isUnsaved = Boolean(record.isUnsaved);
  const callerNumber = record.number || record.phoneNumber || '';
  const regLine = [callerNumber, record.registeredName]
    .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx)
    .join(' • ');
  const turns = Array.isArray(record.callChat)
    ? record.callChat
    : Array.isArray(record.turns)
    ? record.turns
    : [];
  const summary = record.callSummary || null;
  const callStateLabel = isLive
    ? record.callState === 'RINGING'
      ? 'RINGING'
      : 'OFFHOOK // LIVE'
    : `ENDED // ${record.callState || 'IDLE'}`;

  const handleSubmitNote = () => {
    const clean = noteInput.trim();
    if (!clean || !onAddNoteTurn) return;
    Haptics.selectionAsync().catch(() => {});
    onAddNoteTurn(activeSpeaker, clean);
    setNoteInput('');
  };

  return (
    <TacticalBlock
      borderColor={isWhatsAppCall ? '#25D366' : isLive ? COLORS.accent : COLORS.amber}
      padding={10}
      style={styles.cardWrap}
    >
      <View style={styles.badgeBar}>
        <View
          style={[
            styles.sourcePill,
            isWhatsAppCall ? styles.sourceWhatsApp : styles.sourceSim,
          ]}
        >
          <Text
            style={[
              styles.sourcePillText,
              { color: isWhatsAppCall ? '#25D366' : COLORS.accent },
            ]}
          >
            {isWhatsAppCall ? `WHATSAPP CALL • ${mediaLabel}` : 'SIM CALL'}
          </Text>
        </View>
        {isUnsaved && (
          <View style={styles.unsavedPill}>
            <Text style={styles.unsavedPillText}>UNSAVED</Text>
          </View>
        )}
      </View>

      <View style={styles.topRow}>
        <View style={styles.titleCol}>
          <Text numberOfLines={1} style={styles.headerTitle}>
            [+] CALL // {callerName.toUpperCase()}
          </Text>
          <Text numberOfLines={1} style={styles.headerSub}>
            {callStateLabel} • {regLine || 'Voice Line'} • {record.duration || '00m 00s'}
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
              {activeSpeaker === 'ME' ? '[ME ->]' : '[CALLER <-]'}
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
  );
}

export default React.memo(CallTranscriptCard);

const styles = StyleSheet.create({
  cardWrap: {
    width: '94%',
    alignSelf: 'center',
    marginTop: 8,
  },
  badgeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  sourcePill: {
    borderWidth: 1.5,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 2.5,
  },
  sourceWhatsApp: {
    borderColor: '#25D366',
    backgroundColor: 'rgba(37, 211, 102, 0.16)',
  },
  sourceSim: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  sourcePillText: {
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  unsavedPill: {
    borderWidth: 1.5,
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  unsavedPillText: {
    color: COLORS.amber,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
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
    fontSize: 10.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  headerSub: {
    color: COLORS.amber,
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
    backgroundColor: COLORS.blockAlt,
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
    backgroundColor: '#12151B',
    borderWidth: 1.5,
    borderColor: COLORS.border,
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
    borderWidth: 1.5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  bubbleMe: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: '#34D399',
    borderBottomRightRadius: 2,
  },
  bubbleCaller: {
    backgroundColor: '#1E232D',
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
    backgroundColor: '#12151B',
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 5,
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
  },
  sendBtn: {
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  sendBtnText: {
    color: COLORS.accent,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  summaryBox: {
    marginTop: 7,
    backgroundColor: 'rgba(77, 182, 172, 0.10)',
    borderWidth: 1.5,
    borderColor: COLORS.accent,
    borderRadius: 6,
    padding: 7,
    gap: 3,
  },
  summaryHeading: {
    color: COLORS.accent,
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
});
