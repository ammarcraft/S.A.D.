import { useCallback, useEffect, useRef, useState } from 'react';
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
 * Detects sharp room knocks / doorbell spikes purely on-device without uploading audio.
 */
export function useSoundRadar({ onKnockDetected }) {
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

  useEffect(() => {
    onKnockRef.current = onKnockDetected;
  }, [onKnockDetected]);

  const recorder = useAudioRecorder(RECORDER_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 100);

  const fireKnockAlert = useCallback((source = 'LIVE MIC') => {
    const now = Date.now();
    if (now - lastKnockTimeRef.current < 2200 && source === 'LIVE MIC') {
      return;
    }
    lastKnockTimeRef.current = now;
    setLastTriggerSource(source);
    setKnockAlertActive(true);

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
    } catch (_err) {
      // ignore stop errors
    }
  }, [recorder]);

  const toggleRadar = useCallback(async () => {
    if (radarEnabled) {
      await stopRadar();
    } else {
      await startRadar();
    }
  }, [radarEnabled, startRadar, stopRadar]);

  // Process local dBFS metering frames for transient spike detection
  useEffect(() => {
    if (!radarEnabled || !recorderState.isRecording) return;
    if (typeof recorderState.metering !== 'number') return;

    const db = Math.max(-90, Math.min(0, recorderState.metering));
    setDbLevel(Math.round(db));

    // Normalize -60..0 dB to 0..1 for HUD radar visualization
    const norm = Math.max(0, Math.min(1, (db + 60) / 55));
    setNormalizedLevel(norm);

    const delta = db - baselineDbRef.current;
    // Detect sharp knock/doorbell transient above ambient noise floor
    if (db > -18 && delta > 18) {
      fireKnockAlert('LIVE MIC');
    }

    // Slow rolling ambient baseline so steady speech/fan noise adapts
    baselineDbRef.current = baselineDbRef.current * 0.92 + db * 0.08;
  }, [radarEnabled, recorderState.isRecording, recorderState.metering, fireKnockAlert]);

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
