import { useCallback, useEffect, useRef, useState } from 'react';
import { Vibration } from 'react-native';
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

/**
 * ANC Headphone Sound Radar using local expo-audio metering.
 * Detects sharp room knocks or voice call-outs purely on-device and triggers
 * a subtle double-pulse vibration ([0, 75, 55, 75]) + "Knock! Knock!" HUD alert.
 */
export function useSoundRadar({ onKnockDetected, isAccessEnabled = false }) {
  const [radarEnabled, setRadarEnabled] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [dbLevel, setDbLevel] = useState(-60);
  const [normalizedLevel, setNormalizedLevel] = useState(0);
  const [knockAlertActive, setKnockAlertActive] = useState(false);
  const [lastTriggerSource, setLastTriggerSource] = useState(null);

  const baselineDbRef = useRef(-48);
  const lastKnockTimeRef = useRef(0);
  const bannerTimerRef = useRef(null);
  const onKnockRef = useRef(onKnockDetected);
  const isAccessRef = useRef(Boolean(isAccessEnabled));
  isAccessRef.current = Boolean(isAccessEnabled);

  useEffect(() => {
    onKnockRef.current = onKnockDetected;
  }, [onKnockDetected]);

  const recorder = useAudioRecorder(RECORDER_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 100);

  const fireKnockAlert = useCallback((source = 'LIVE MIC') => {
    if (!isAccessRef.current) return;
    const now = Date.now();
    if (now - lastKnockTimeRef.current < 2200 && source === 'LIVE MIC') {
      return;
    }
    lastKnockTimeRef.current = now;
    setLastTriggerSource(source);
    setKnockAlertActive(true);

    // Subtle, gentle double-tap vibration for Knock! Knock! alert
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

  const startRadar = useCallback(async () => {
    if (!isAccessRef.current) {
      return false;
    }
    try {
      const perm = await requestRecordingPermissionsAsync();
      setPermissionGranted(Boolean(perm?.granted));
      if (!perm?.granted) {
        return false;
      }

      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: 'mixWithOthers',
      });

      if (!recorder.isRecording) {
        await recorder.prepareToRecordAsync(RECORDER_OPTIONS);
        recorder.record();
      }
      setRadarEnabled(true);
      return true;
    } catch (_err) {
      setRadarEnabled(false);
      return false;
    }
  }, [recorder]);

  const stopRadar = useCallback(async () => {
    setRadarEnabled(false);
    setDbLevel(-60);
    setNormalizedLevel(0);
    try {
      if (recorder.isRecording) {
        await recorder.stop();
      }
    } catch (_err) {}
  }, [recorder]);

  const toggleRadar = useCallback(async () => {
    if (radarEnabled) {
      await stopRadar();
    } else {
      await startRadar();
    }
  }, [radarEnabled, startRadar, stopRadar]);

  // Hard cut-off: stop microphone Audio.Recording completely whenever Privacy Lock is engaged
  useEffect(() => {
    if (!isAccessEnabled) {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      setKnockAlertActive(false);
      stopRadar();
    }
  }, [isAccessEnabled, stopRadar]);

  // Process local dBFS metering frames for transient knock or voice call-out spikes
  useEffect(() => {
    if (!isAccessEnabled || !radarEnabled || !recorderState.isRecording) return;
    if (typeof recorderState.metering !== 'number') return;

    const db = Math.max(-90, Math.min(0, recorderState.metering));
    setDbLevel(Math.round(db));

    const norm = Math.max(0, Math.min(1, (db + 60) / 55));
    setNormalizedLevel(norm);

    const delta = db - baselineDbRef.current;
    if (db > -28 || (delta > 12 && db > -44)) {
      fireKnockAlert('LIVE MIC');
    }

    baselineDbRef.current = baselineDbRef.current * 0.92 + db * 0.08;
  }, [isAccessEnabled, radarEnabled, recorderState.isRecording, recorderState.metering, fireKnockAlert]);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      if (recorder.isRecording) {
        recorder.stop().catch(() => {});
      }
    };
  }, [recorder]);

  return {
    radarEnabled,
    isRecording: recorderState.isRecording,
    permissionGranted,
    dbLevel,
    normalizedLevel,
    knockAlertActive,
    lastTriggerSource,
    toggleRadar,
    startRadar,
    stopRadar,
    triggerTestKnock: () => fireKnockAlert('SIMULATED'),
  };
}
