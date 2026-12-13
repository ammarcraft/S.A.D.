import { useCallback, useEffect, useRef, useState } from 'react';
import { Vibration } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Haptics from 'expo-haptics';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';

const RECORDER_OPTIONS = {
  ...RecordingPresets.LOW_QUALITY,
  isMeteringEnabled: true,
};

const VOICE_CLIP_MS = 1800;

/**
 * Unified Sound Radar + Hands-Free Voice-Activity Detection (VAD) hook using expo-audio.
 * - Pauses Audio.Recording completely while BiometricGateway is active (paused=true)
 *   or when Master Privacy Switch is OFF (isAccessEnabled=false).
 * - Monitors sharp knocks for "Knock! Knock!" alerts when radarEnabled is true.
 * - Detects speech crossing VAD threshold when voiceEnabled is true, records a 1.8s clip,
 *   reads audio_base64 safely, and delivers cadence stats for PC or local fallback matching.
 */
export function useSoundRadar({
  onKnockDetected,
  onVoiceClipReady,
  isAccessEnabled = false,
  paused = false,
  voiceEnabled = false,
  voiceBridgeLive = false,
}) {
  const [radarEnabled, setRadarEnabled] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [dbLevel, setDbLevel] = useState(-60);
  const [normalizedLevel, setNormalizedLevel] = useState(0);
  const [knockAlertActive, setKnockAlertActive] = useState(false);
  const [lastTriggerSource, setLastTriggerSource] = useState(null);
  const [voiceCapturing, setVoiceCapturing] = useState(false);

  const baselineDbRef = useRef(-50);
  const dbLevelRef = useRef(-60);
  const normalizedLevelRef = useRef(0);
  const lastUiSyncAtRef = useRef(0);
  const lastCommittedDbRef = useRef(-60);
  const lastKnockTimeRef = useRef(0);
  const bannerTimerRef = useRef(null);

  const voiceCapturingRef = useRef(false);
  const voiceClipTimerRef = useRef(null);
  const lastVoiceClipAtRef = useRef(0);
  const vadStatsRef = useRef({
    syllableCount: 0,
    inSyllable: false,
    peakDb: -60,
    startAt: 0,
    lastPeakAt: 0,
    secondPeakAt: 0,
  });

  const onKnockRef = useRef(onKnockDetected);
  onKnockRef.current = onKnockDetected;
  const onVoiceClipRef = useRef(onVoiceClipReady);
  onVoiceClipRef.current = onVoiceClipReady;

  const canRunAudio = Boolean(isAccessEnabled) && !Boolean(paused);
  const voiceListeningActive = Boolean(voiceEnabled) && Boolean(voiceBridgeLive);
  const shouldListenMic = canRunAudio && (radarEnabled || voiceListeningActive);

  const canRunAudioRef = useRef(canRunAudio);
  canRunAudioRef.current = canRunAudio;
  const shouldListenRef = useRef(shouldListenMic);
  shouldListenRef.current = shouldListenMic;
  const radarEnabledRef = useRef(radarEnabled);
  radarEnabledRef.current = radarEnabled;
  const voiceEnabledRef = useRef(voiceListeningActive);
  voiceEnabledRef.current = voiceListeningActive;

  const recorder = useAudioRecorder(RECORDER_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 200);

  const fireKnockAlert = useCallback((source = 'LIVE MIC') => {
    if (!canRunAudioRef.current) return;
    const now = Date.now();
    if (now - lastKnockTimeRef.current < 2200 && source === 'LIVE MIC') {
      return;
    }
    lastKnockTimeRef.current = now;
    setLastTriggerSource(source);
    setKnockAlertActive(true);

    try {
      Vibration.vibrate([0, 80, 60, 80]);
    } catch (_vErr) {}
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});

    if (onKnockRef.current) {
      onKnockRef.current(source);
    }

    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => {
      setKnockAlertActive(false);
    }, 3600);
  }, []);

  const ensureRecorderStarted = useCallback(async () => {
    if (!canRunAudioRef.current) return false;
    try {
      const perm = await requestRecordingPermissionsAsync();
      setPermissionGranted(Boolean(perm?.granted));
      if (!perm?.granted || !canRunAudioRef.current) return false;

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: 'mixWithOthers',
      });

      if (!canRunAudioRef.current) return false;
      if (!recorder.isRecording) {
        await recorder.prepareToRecordAsync(RECORDER_OPTIONS);
        recorder.record();
      }
      return true;
    } catch (_err) {
      return false;
    }
  }, [recorder]);

  const stopRecorderHard = useCallback(async () => {
    if (voiceClipTimerRef.current) {
      clearTimeout(voiceClipTimerRef.current);
      voiceClipTimerRef.current = null;
    }
    voiceCapturingRef.current = false;
    setVoiceCapturing(false);
    dbLevelRef.current = -60;
    normalizedLevelRef.current = 0;
    lastCommittedDbRef.current = -60;
    setDbLevel(-60);
    setNormalizedLevel(0);
    try {
      if (recorder.isRecording) {
        await recorder.stop();
      }
    } catch (_err) {}
  }, [recorder]);

  const startRadar = useCallback(async () => {
    if (!canRunAudioRef.current) return false;
    setRadarEnabled(true);
    const ok = await ensureRecorderStarted();
    if (!ok) setRadarEnabled(false);
    return ok;
  }, [ensureRecorderStarted]);

  const stopRadar = useCallback(async () => {
    setRadarEnabled(false);
    if (!voiceEnabledRef.current) {
      await stopRecorderHard();
    }
  }, [stopRecorderHard]);

  const toggleRadar = useCallback(async () => {
    if (radarEnabled) {
      await stopRadar();
    } else {
      await startRadar();
    }
  }, [radarEnabled, startRadar, stopRadar]);

  // Auto-start mic stream cleanly for Hands-Free Voice OR Sound Radar when unlocked
  useEffect(() => {
    if (!shouldListenMic) {
      if (!canRunAudio) {
        if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
        setKnockAlertActive(false);
        setRadarEnabled(false);
      }
      stopRecorderHard();
      return;
    }

    ensureRecorderStarted();
  }, [shouldListenMic, canRunAudio, ensureRecorderStarted, stopRecorderHard]);

  const finalizeVoiceClip = useCallback(async () => {
    if (!voiceCapturingRef.current) return;
    voiceCapturingRef.current = false;
    setVoiceCapturing(false);
    lastVoiceClipAtRef.current = Date.now();

    const stats = { ...vadStatsRef.current };
    const durationMs = Math.max(400, Date.now() - (stats.startAt || Date.now()));
    let audioBase64 = '';
    let clipUri = '';

    try {
      if (recorder.isRecording) {
        await recorder.stop();
      }
      clipUri = recorder.uri || '';
      if (clipUri) {
        audioBase64 = await FileSystem.readAsStringAsync(clipUri, {
          encoding: FileSystem.EncodingType.Base64,
        }).catch(() => '');
      }
    } catch (_err) {
    } finally {
      if (clipUri) {
        FileSystem.deleteAsync(clipUri, { idempotent: true }).catch(() => {});
      }
    }

    // Resume continuous listener right away if voice/radar still armed
    if (shouldListenRef.current && canRunAudioRef.current) {
      ensureRecorderStarted();
    }

    // Require at least 2 distinct vocal syllable peaks within 1.2s to eliminate background room noise false triggers
    const twoPeaksWithinWindow =
      (stats.syllableCount || 0) >= 2 &&
      stats.secondPeakAt > 0 &&
      stats.secondPeakAt - stats.startAt <= 1200;

    if (voiceEnabledRef.current && twoPeaksWithinWindow && onVoiceClipRef.current) {
      onVoiceClipRef.current({
        audioBase64,
        format: 'm4a',
        syllableCount: stats.syllableCount,
        peakDb: stats.peakDb || -24,
        durationMs,
      });
    }
  }, [recorder, ensureRecorderStarted]);

  // Process metering frames for knocks (Sound Radar) + speech VAD (Hands-Free Voice Commands)
  useEffect(() => {
    if (!shouldListenMic || !recorderState.isRecording) return;
    if (typeof recorderState.metering !== 'number') return;

    const db = Math.max(-90, Math.min(0, recorderState.metering));
    const roundedDb = Math.round(db);
    const norm = Math.max(0, Math.min(1, (db + 60) / 55));
    const delta = db - baselineDbRef.current;

    dbLevelRef.current = roundedDb;
    normalizedLevelRef.current = norm;

    // 1. Sharp knock spike detection
    if (radarEnabledRef.current && (db > -25 || (delta > 15 && db > -38))) {
      fireKnockAlert('LIVE MIC');
    }

    // 2. High-threshold Speech VAD: require onset > -26dB (+11dB over floor) and 2 syllable peaks in 1.2s
    if (voiceEnabledRef.current) {
      const now = Date.now();
      if (!voiceCapturingRef.current) {
        if (db > -26 && delta > 11 && now - lastVoiceClipAtRef.current > 2600) {
          voiceCapturingRef.current = true;
          setVoiceCapturing(true);
          vadStatsRef.current = {
            syllableCount: 1,
            inSyllable: true,
            peakDb: db,
            startAt: now,
            lastPeakAt: now,
            secondPeakAt: 0,
          };
          if (voiceClipTimerRef.current) clearTimeout(voiceClipTimerRef.current);
          voiceClipTimerRef.current = setTimeout(() => {
            finalizeVoiceClip();
          }, VOICE_CLIP_MS);
        }
      } else {
        const s = vadStatsRef.current;
        if (db > s.peakDb) s.peakDb = db;
        if (
          !s.inSyllable &&
          db > -25 &&
          delta > 9 &&
          now - s.lastPeakAt >= 180 &&
          now - s.startAt <= 1200
        ) {
          s.inSyllable = true;
          s.syllableCount += 1;
          s.lastPeakAt = now;
          if (s.syllableCount === 2) {
            s.secondPeakAt = now;
          }
        } else if (s.inSyllable && db < -34) {
          s.inSyllable = false;
        }
      }
    }

    if (!voiceCapturingRef.current) {
      baselineDbRef.current = baselineDbRef.current * 0.92 + db * 0.08;
    }

    const now = Date.now();
    if (
      now - lastUiSyncAtRef.current >= 300 &&
      Math.abs(roundedDb - lastCommittedDbRef.current) >= 2
    ) {
      lastUiSyncAtRef.current = now;
      lastCommittedDbRef.current = roundedDb;
      setDbLevel(roundedDb);
      setNormalizedLevel(norm);
    }
  }, [
    shouldListenMic,
    recorderState.isRecording,
    recorderState.metering,
    fireKnockAlert,
    finalizeVoiceClip,
  ]);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      if (voiceClipTimerRef.current) clearTimeout(voiceClipTimerRef.current);
      if (recorder.isRecording) {
        recorder.stop().catch(() => {});
      }
    };
  }, [recorder]);

  return {
    radarEnabled,
    isRecording: recorderState.isRecording,
    isMicListening: Boolean(recorderState.isRecording && shouldListenMic),
    voiceCapturing,
    permissionGranted,
    dbLevel,
    dbLevelRef,
    normalizedLevel,
    normalizedLevelRef,
    knockAlertActive,
    lastTriggerSource,
    toggleRadar,
    startRadar,
    stopRadar,
    triggerTestKnock: () => fireKnockAlert('SIMULATED'),
  };
}
