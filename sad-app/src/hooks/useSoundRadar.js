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
 * - Pauses Audio.Recording completely while BiometricGateway is active (paused=true)
 *   or when Master Privacy Switch is OFF (isAccessEnabled=false) to preserve 60 FPS
 *   and prevent camera/microphone contention on the main thread.
 * - Stores live dB ticks in useRef and throttles React UI updates to ~300ms.
 */
export function useSoundRadar({
  onKnockDetected,
  isAccessEnabled = false,
  paused = false,
}) {
  const [radarEnabled, setRadarEnabled] = useState(false);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [dbLevel, setDbLevel] = useState(-60);
  const [normalizedLevel, setNormalizedLevel] = useState(0);
  const [knockAlertActive, setKnockAlertActive] = useState(false);
  const [lastTriggerSource, setLastTriggerSource] = useState(null);

  const baselineDbRef = useRef(-48);
  const dbLevelRef = useRef(-60);
  const normalizedLevelRef = useRef(0);
  const lastUiSyncAtRef = useRef(0);
  const lastCommittedDbRef = useRef(-60);
  const lastKnockTimeRef = useRef(0);
  const bannerTimerRef = useRef(null);
  const onKnockRef = useRef(onKnockDetected);

  const canRunAudioRef = useRef(Boolean(isAccessEnabled) && !Boolean(paused));
  canRunAudioRef.current = Boolean(isAccessEnabled) && !Boolean(paused);

  useEffect(() => {
    onKnockRef.current = onKnockDetected;
  }, [onKnockDetected]);

  const recorder = useAudioRecorder(RECORDER_OPTIONS);
  const recorderState = useAudioRecorderState(recorder, 220);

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

  const startRadar = useCallback(async () => {
    if (!canRunAudioRef.current) {
      return false;
    }
    try {
      const perm = await requestRecordingPermissionsAsync();
      setPermissionGranted(Boolean(perm?.granted));
      if (!perm?.granted || !canRunAudioRef.current) {
        return false;
      }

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
      setRadarEnabled(true);
      return true;
    } catch (_err) {
      setRadarEnabled(false);
      return false;
    }
  }, [recorder]);

  const stopRadar = useCallback(async () => {
    setRadarEnabled(false);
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

  const toggleRadar = useCallback(async () => {
    if (radarEnabled) {
      await stopRadar();
    } else {
      await startRadar();
    }
  }, [radarEnabled, startRadar, stopRadar]);

  // Hard cut-off / pause while BiometricGateway is active or Privacy Lock is ON
  useEffect(() => {
    if (!isAccessEnabled || paused) {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      setKnockAlertActive(false);
      stopRadar();
    }
  }, [isAccessEnabled, paused, stopRadar]);

  // Process metering ticks inside refs and throttle React state updates
  useEffect(() => {
    if (!isAccessEnabled || paused || !radarEnabled || !recorderState.isRecording) return;
    if (typeof recorderState.metering !== 'number') return;

    const db = Math.max(-90, Math.min(0, recorderState.metering));
    const roundedDb = Math.round(db);
    const norm = Math.max(0, Math.min(1, (db + 60) / 55));

    dbLevelRef.current = roundedDb;
    normalizedLevelRef.current = norm;

    const delta = db - baselineDbRef.current;
    if (db > -28 || (delta > 12 && db > -44)) {
      fireKnockAlert('LIVE MIC');
    }
    baselineDbRef.current = baselineDbRef.current * 0.92 + db * 0.08;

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
  }, [isAccessEnabled, paused, radarEnabled, recorderState.isRecording, recorderState.metering, fireKnockAlert]);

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
