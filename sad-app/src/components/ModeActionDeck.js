import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { COLORS, SENSITIVITY_PRESETS } from '../constants/theme';
import VoiceTriggerControl from './VoiceTriggerControl';

const SIM_ALERTS = [
  { title: 'Slack • Alex', body: 'Pushed hotfix to bridge branch' },
  { title: 'Calendar • 10m', body: 'Spatial UI Hardware Demo' },
  { title: 'Messages • Maya', body: 'Studio access PIN: 4829' },
];

function TactileZoomSlider({ onZoomStep }) {
  const thumbX = useRef(new Animated.Value(0)).current;
  const lastStepAtRef = useRef(0);
  const onZoomRef = useRef(onZoomStep);
  onZoomRef.current = onZoomStep;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderMove: (_, gs) => {
          const clamped = Math.max(-34, Math.min(34, gs.dx));
          thumbX.setValue(clamped);
          const now = Date.now();
          if (Math.abs(clamped) > 12 && now - lastStepAtRef.current > 180) {
            lastStepAtRef.current = now;
            const delta = clamped > 0 ? 2 : -2;
            Haptics.selectionAsync().catch(() => {});
            onZoomRef.current(delta);
          }
        },
        onPanResponderRelease: () => {
          Animated.spring(thumbX, {
            toValue: 0,
            tension: 180,
            friction: 14,
            useNativeDriver: true,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(thumbX, {
            toValue: 0,
            tension: 180,
            friction: 14,
            useNativeDriver: true,
          }).start();
        },
      }),
    [thumbX]
  );

  return (
    <View style={styles.zoomSliderShell} {...panResponder.panHandlers}>
      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => {
          Haptics.selectionAsync().catch(() => {});
          onZoomStep(-2);
        }}
        style={styles.zoomStepBtn}
      >
        <Text style={styles.zoomStepText}>-2</Text>
      </TouchableOpacity>

      <View style={styles.zoomTrack}>
        <View style={styles.zoomCenterTick} />
        <Animated.View
          style={[styles.zoomThumb, { transform: [{ translateX: thumbX }] }]}
        />
      </View>

      <TouchableOpacity
        activeOpacity={0.75}
        onPress={() => {
          Haptics.selectionAsync().catch(() => {});
          onZoomStep(2);
        }}
        style={styles.zoomStepBtn}
      >
        <Text style={styles.zoomStepText}>+2</Text>
      </TouchableOpacity>
    </View>
  );
}

/**
 * Hacktoberfest Modular Block Control Deck below the Spatial Tactical Visor.
 * Enforces live authority permissions from PC Admin Dashboard and renders
 * mode-specific controls (including Air Mouse Sensitivity Selector).
 */
export default function ModeActionDeck({
  activeMode,
  activeUser,
  onSendAction,
  // 01 GUARD
  simIndex,
  onCyclePeekAway,
  radarEnabled,
  dbLevel,
  normalizedLevel,
  onToggleRadar,
  onTestKnock,
  // 02 AIR MOUSE
  sensitivity,
  onSelectSensitivity,
  airCursor,
  lastGestureLabel,
  // 03 TELEPORT
  gazeFacingLaptop,
  onToggleGaze,
  // Hands-free Voice
  voiceEnabled,
  voiceAvailable,
  voiceActive,
  lastHeardPhrase,
  lastTriggeredCmd,
  onToggleVoice,
  onManualVoiceCommand,
  // Desk Double-Tap + TX footer
  zDelta,
  tapState,
  onTestDoubleTap,
  lastPayload,
}) {
  const [clipText, setClipText] = useState('S.A.D. Clipboard Ready');
  const [ocrText, setOcrText] = useState('Scanned Note: S.A.D. Demo #42');
  const [teleportBadge, setTeleportBadge] = useState(null);
  const [alertIdx, setAlertIdx] = useState(0);
  const [gazeNotice, setGazeNotice] = useState(null);

  const perms = activeUser?.permissions || { airMouse: true, teleport: true, deskMute: true };
  const airMouseAllowed = perms.airMouse !== false;
  const teleportAllowed = perms.teleport !== false;
  const deskMuteAllowed = perms.deskMute !== false;

  const pillY = useRef(new Animated.Value(0)).current;
  const clipRef = useRef(clipText);
  clipRef.current = clipText;

  const refreshClipboard = useCallback(async () => {
    try {
      const val = await Clipboard.getStringAsync();
      if (val && val.trim().length > 0) {
        setClipText(val.trim());
      }
    } catch (_err) {}
  }, []);

  useEffect(() => {
    if (activeMode.id === 'TELEPORT') {
      refreshClipboard();
    }
  }, [activeMode.id, refreshClipboard]);

  const flickResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => teleportAllowed,
        onMoveShouldSetPanResponder: (_, gs) => teleportAllowed && Math.abs(gs.dy) > 4,
        onPanResponderMove: (_, gs) => {
          pillY.setValue(Math.min(16, Math.max(-68, gs.dy)));
        },
        onPanResponderRelease: (_, gs) => {
          if (gs.dy < -28 || gs.vy < -0.5) {
            Animated.timing(pillY, {
              toValue: -86,
              duration: 120,
              useNativeDriver: true,
            }).start(() => {
              onSendAction({
                action: 'PASTE_TEXT',
                text: clipRef.current,
                source: 'CLIPBOARD',
              });
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
              setTeleportBadge('CLIPBOARD -> PC VAULT');
              setTimeout(() => setTeleportBadge(null), 1600);
              pillY.setValue(12);
              Animated.spring(pillY, {
                toValue: 0,
                tension: 140,
                friction: 14,
                useNativeDriver: true,
              }).start();
            });
          } else {
            Animated.spring(pillY, {
              toValue: 0,
              tension: 160,
              friction: 15,
              useNativeDriver: true,
            }).start();
          }
        },
      }),
    [onSendAction, pillY, teleportAllowed]
  );

  const handleSimulateAlert = () => {
    if (!teleportAllowed) return;
    const alert = SIM_ALERTS[alertIdx % SIM_ALERTS.length];
    setAlertIdx((i) => i + 1);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (gazeFacingLaptop) {
      onSendAction({ action: 'GAZE_ALERT', title: alert.title, body: alert.body });
      setGazeNotice(`PC HUD -> ${alert.title}`);
    } else {
      setGazeNotice(`LOCAL -> ${alert.title}`);
    }
    setTimeout(() => setGazeNotice(null), 2000);
  };

  return (
    <View style={styles.deck}>
      {activeMode.id === 'GUARD' && (
        <View style={styles.modeGroup}>
          <TouchableOpacity
            activeOpacity={0.82}
            onPress={onCyclePeekAway}
            style={styles.blockBtnWide}
          >
            <Text style={styles.blockBtnText}>
              {simIndex === 0
                ? '[!] TEST PEEK / AWAY PRIVACY SHUTTER'
                : simIndex === 1
                ? 'SIMULATE AWAY LOCK'
                : 'RESTORE PRESENCE LOCK'}
            </Text>
          </TouchableOpacity>

          <View style={styles.sensorBlock}>
            <TouchableOpacity
              activeOpacity={0.82}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                onToggleRadar();
              }}
              style={[styles.sensorToggle, radarEnabled && styles.sensorToggleActive]}
            >
              <View
                style={[
                  styles.sensorDot,
                  { backgroundColor: radarEnabled ? COLORS.accent : COLORS.textSecondary },
                ]}
              />
              <Text style={[styles.sensorTitle, radarEnabled && { color: COLORS.accent }]}>
                {radarEnabled ? `RADAR ${dbLevel}dB` : 'SOUND RADAR'}
              </Text>
            </TouchableOpacity>

            <View style={styles.meterTrack}>
              <View
                style={[
                  styles.meterFill,
                  { width: `${Math.round(normalizedLevel * 100)}%` },
                ]}
              />
            </View>

            <TouchableOpacity
              activeOpacity={0.8}
              onPress={onTestKnock}
              style={styles.amberChip}
            >
              <Text style={styles.amberChipText}>TEST KNOCK</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {activeMode.id === 'PC_MOUSE' && (
        airMouseAllowed ? (
          <View style={styles.modeGroup}>
            {/* Sensitivity Selector */}
            <View style={styles.sensRow}>
              {SENSITIVITY_PRESETS.map((preset) => {
                const active = Math.abs(sensitivity - preset.value) < 0.05;
                return (
                  <TouchableOpacity
                    key={preset.value}
                    activeOpacity={0.8}
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onSelectSensitivity(preset.value);
                    }}
                    style={[styles.sensBtn, active && styles.sensBtnActive]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.sensText, active && { color: COLORS.amber }]}
                    >
                      [{preset.label}]
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.row}>
              <TactileZoomSlider
                onZoomStep={(delta) => onSendAction({ action: 'ZOOM', delta })}
              />
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onSendAction({ action: 'CLICK' });
                }}
                style={[styles.actionBtn, styles.actionBtnTeal]}
              >
                <Text style={[styles.actionBtnText, { color: COLORS.accent }]}>CLICK</Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  onSendAction({ action: 'RIGHT_CLICK' });
                }}
                style={styles.actionBtn}
              >
                <Text style={styles.actionBtnText}>R-CLK</Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                  onSendAction({ action: 'MEDIA_TOGGLE' });
                }}
                style={styles.actionBtn}
              >
                <Text style={styles.actionBtnText}>MEDIA</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.airHintBlock}>
              <Text numberOfLines={1} style={styles.airHintText}>
                {lastGestureLabel
                  ? `GESTURE: ${lastGestureLabel}`
                  : airCursor
                  ? `CURSOR X:${airCursor.x.toFixed(2)} Y:${airCursor.y.toFixed(2)} (${sensitivity.toFixed(2)}x)`
                  : 'PINCH-SWIPE=TAB | PINCH=CLK | HOLD=DRAG | PINKY=R-CLK'}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.lockedBlock}>
            <Text style={styles.lockedTitle}>[AUTHORITY LOCKED BY PC ADMIN]</Text>
            <Text style={styles.lockedSub}>
              Air Mouse control is disabled for {activeUser?.name || 'Operator'} ({activeUser?.role || 'RESTRICTED'})
            </Text>
          </View>
        )
      )}

      {activeMode.id === 'TELEPORT' && (
        teleportAllowed ? (
          <View style={styles.modeGroup}>
            <View style={styles.row}>
              <Animated.View
                style={[styles.flickBlock, { transform: [{ translateY: pillY }] }]}
                {...flickResponder.panHandlers}
              >
                <Text numberOfLines={1} style={styles.flickText}>
                  {teleportBadge || `▲ FLICK UP: ${clipText}`}
                </Text>
              </Animated.View>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  refreshClipboard();
                }}
                style={styles.syncClipBtn}
              >
                <Text style={styles.syncClipText}>SYNC</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.row}>
              <TextInput
                value={ocrText}
                onChangeText={setOcrText}
                placeholder="Scan-to-Cursor OCR payload..."
                placeholderTextColor={COLORS.textSecondary}
                style={styles.ocrInput}
              />
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => {
                  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                  onSendAction({
                    action: 'PASTE_TEXT',
                    text: ocrText,
                    source: 'SCAN_OCR',
                  });
                  setTeleportBadge('SCAN_OCR -> PC VAULT');
                  setTimeout(() => setTeleportBadge(null), 1600);
                }}
                style={styles.ocrSendBtn}
              >
                <Text style={styles.ocrSendText}>SCAN OCR</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.row}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => {
                  Haptics.selectionAsync().catch(() => {});
                  onToggleGaze();
                }}
                style={[styles.gazeBtn, gazeFacingLaptop && styles.gazeBtnActive]}
              >
                <Text
                  style={[styles.gazeText, gazeFacingLaptop && { color: COLORS.accent }]}
                >
                  {gazeFacingLaptop ? 'GAZE: PC' : 'GAZE: AWAY'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleSimulateAlert}
                style={styles.alertSimBtn}
              >
                <Text numberOfLines={1} style={styles.alertSimText}>
                  {gazeNotice || 'SIMULATE PHONE ALERT'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={styles.lockedBlock}>
            <Text style={styles.lockedTitle}>[AUTHORITY LOCKED BY PC ADMIN]</Text>
            <Text style={styles.lockedSub}>
              OCR & Clipboard Teleportation is disabled for {activeUser?.name || 'Operator'}
            </Text>
          </View>
        )
      )}

      {/* Always-On Hands-Free Voice Block */}
      <VoiceTriggerControl
        voiceEnabled={voiceEnabled}
        voiceAvailable={voiceAvailable}
        voiceActive={voiceActive}
        lastHeardPhrase={lastHeardPhrase}
        lastTriggeredCmd={lastTriggeredCmd}
        onToggleVoice={onToggleVoice}
        onManualCommand={onManualVoiceCommand}
      />

      {/* Safe-Area Bottom Strip: Desk Double-Tap + Last Packet */}
      <View style={styles.footerRow}>
        <View style={styles.accelPod}>
          <Text style={[styles.accelText, !deskMuteAllowed && { color: COLORS.alert }]}>
            {deskMuteAllowed
              ? `DESK Z:${zDelta.toFixed(2)}g [${tapState}]`
              : 'DESK MUTE [LOCKED]'}
          </Text>
          {deskMuteAllowed && (
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={onTestDoubleTap}
              style={styles.amberChip}
            >
              <Text style={styles.amberChipText}>TEST 2x TAP</Text>
            </TouchableOpacity>
          )}
        </View>

        <Text numberOfLines={1} style={styles.packetText}>
          {lastPayload ? `TX:${lastPayload.action}` : 'TX:IDLE'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  deck: {
    width: '94%',
    alignSelf: 'center',
    gap: 6,
  },
  modeGroup: {
    gap: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sensRow: {
    flexDirection: 'row',
    gap: 5,
  },
  sensBtn: {
    flex: 1,
    backgroundColor: COLORS.block,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingVertical: 5,
    alignItems: 'center',
  },
  sensBtnActive: {
    borderColor: COLORS.amber,
    backgroundColor: COLORS.amberSoft,
  },
  sensText: {
    color: COLORS.textSecondary,
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  lockedBlock: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.alert,
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 12,
    alignItems: 'center',
    gap: 4,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  lockedTitle: {
    color: COLORS.alert,
    fontSize: 11,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  lockedSub: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontFamily: 'monospace',
    textAlign: 'center',
  },
  blockBtnWide: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  blockBtnText: {
    color: COLORS.amber,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  sensorBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 5,
    gap: 7,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
  },
  sensorToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 5,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  sensorToggleActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  sensorDot: {
    width: 6,
    height: 6,
    borderRadius: 2,
  },
  sensorTitle: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  meterTrack: {
    flex: 1,
    height: 6,
    borderRadius: 2,
    backgroundColor: COLORS.bg,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  meterFill: {
    height: '100%',
    backgroundColor: COLORS.accent,
  },
  amberChip: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 1.5,
    borderColor: COLORS.amber,
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  amberChipText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  zoomSliderShell: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 5,
    height: 31,
    gap: 4,
  },
  zoomStepBtn: {
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  zoomStepText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  zoomTrack: {
    flex: 1,
    height: 5,
    borderRadius: 2,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomCenterTick: {
    width: 2,
    height: 9,
    backgroundColor: COLORS.border,
  },
  zoomThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 3,
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.amber,
  },
  actionBtn: {
    flex: 0.9,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    height: 31,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnTeal: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  actionBtnText: {
    color: COLORS.textPrimary,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  airHintBlock: {
    backgroundColor: COLORS.block,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    alignItems: 'center',
  },
  airHintText: {
    color: COLORS.amber,
    fontSize: 9,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  flickBlock: {
    flex: 1,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.accent,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  flickText: {
    color: COLORS.textPrimary,
    fontSize: 10,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  syncClipBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  syncClipText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  ocrInput: {
    flex: 1,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    color: COLORS.textPrimary,
    fontSize: 10.5,
    fontFamily: 'monospace',
    paddingHorizontal: 10,
    height: 32,
  },
  ocrSendBtn: {
    backgroundColor: COLORS.blockAlt,
    borderWidth: 2,
    borderColor: COLORS.amber,
    borderRadius: 8,
    paddingHorizontal: 10,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ocrSendText: {
    color: COLORS.amber,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
  },
  gazeBtn: {
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  gazeBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  gazeText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  alertSimBtn: {
    flex: 1,
    backgroundColor: COLORS.block,
    borderWidth: 2,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
  },
  alertSimText: {
    color: COLORS.textPrimary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  accelPod: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  accelText: {
    color: COLORS.textSecondary,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontVariant: ['tabular-nums'],
  },
  packetText: {
    color: COLORS.accent,
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '700',
    maxWidth: 112,
    textAlign: 'right',
  },
});
