import { useCallback, useEffect, useRef, useState } from 'react';
import * as Haptics from 'expo-haptics';

/**
 * Event-Driven Sensor Cascading & MediaPipe-driven Privacy Shield controller.
 * - Guard mode runs at 3 FPS [ECO]
 * - Air Mouse mode scales to 20 FPS [BOOST]
 * - Teleport mode runs at 12 FPS [SYNC]
 * Triggers frosted BlurView shutter when >= 2 faces (PEEK) or 0 faces for 3s (AWAY).
 */
export function usePrivacyPresence({
  activeMode,
  isAuthenticated,
  onLogBreach,
}) {
  const [breachReason, setBreachReason] = useState(null); // null | 'PEEK' | 'AWAY'
  const [simIndex, setSimIndex] = useState(0);
  const [frameTick, setFrameTick] = useState(0);
  const [faceCount, setFaceCount] = useState(1);
  const [gazeFacingLaptop, setGazeFacingLaptop] = useState(true);

  const zeroFaceSinceRef = useRef(null);
  const lastLoggedBreachRef = useRef(0);
  const onLogBreachRef = useRef(onLogBreach);
  onLogBreachRef.current = onLogBreach;

  const isGuardMode = activeMode.id === 'GUARD';
  const cascadeFps = activeMode.fps;

  useEffect(() => {
    const intervalMs = Math.max(50, Math.round(1000 / cascadeFps));
    const timer = setInterval(() => {
      setFrameTick((t) => (t + 1) % 1000);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [cascadeFps]);

  const fireBreach = useCallback((reason) => {
    setBreachReason((prev) => {
      if (prev === reason) return prev;
      Haptics.notificationAsync(
        reason === 'PEEK'
          ? Haptics.NotificationFeedbackType.Error
          : Haptics.NotificationFeedbackType.Warning
      ).catch(() => {});

      const now = Date.now();
      if (now - lastLoggedBreachRef.current > 2000 && onLogBreachRef.current) {
        lastLoggedBreachRef.current = now;
        onLogBreachRef.current(reason);
      }
      return reason;
    });
  }, []);

  const handleVisorFaceCount = useCallback(
    (count) => {
      setFaceCount(count);
      setGazeFacingLaptop(count >= 1);

      if (!isAuthenticated || !isGuardMode) {
        zeroFaceSinceRef.current = null;
        return;
      }

      if (count >= 2) {
        zeroFaceSinceRef.current = null;
        setSimIndex(1);
        fireBreach('PEEK');
        return;
      }

      if (count === 0) {
        if (!zeroFaceSinceRef.current) {
          zeroFaceSinceRef.current = Date.now();
        } else if (Date.now() - zeroFaceSinceRef.current >= 3000) {
          setSimIndex(2);
          fireBreach('AWAY');
        }
      } else {
        zeroFaceSinceRef.current = null;
      }
    },
    [isAuthenticated, isGuardMode, fireBreach]
  );

  const cyclePeekAwaySimulation = useCallback(() => {
    const next = (simIndex + 1) % 3;
    setSimIndex(next);
    if (next === 0) {
      zeroFaceSinceRef.current = null;
      setBreachReason(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } else if (next === 1) {
      fireBreach('PEEK');
    } else {
      fireBreach('AWAY');
    }
  }, [simIndex, fireBreach]);

  const clearBreach = useCallback(() => {
    zeroFaceSinceRef.current = null;
    setBreachReason(null);
    setSimIndex(0);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }, []);

  const presenceLabel =
    breachReason === 'PEEK'
      ? 'BREACH: 2+ FACES'
      : breachReason === 'AWAY'
      ? 'AWAY LOCK: 0 FACES'
      : faceCount >= 1
      ? `LOCKED // ${faceCount} FACE${faceCount > 1 ? 'S' : ''}`
      : 'SCANNING FACE...';

  return {
    cascadeFps,
    frameTick,
    faceCount,
    breachReason,
    isShieldActive: breachReason !== null,
    simIndex,
    presenceLabel,
    gazeFacingLaptop,
    setGazeFacingLaptop,
    handleVisorFaceCount,
    cyclePeekAwaySimulation,
    clearBreach,
  };
}
