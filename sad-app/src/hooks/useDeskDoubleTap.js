import { useCallback, useEffect, useRef, useState } from 'react';
import { Accelerometer } from 'expo-sensors';
import * as Haptics from 'expo-haptics';

/**
 * Stealth Desk Double-Tap detector using 50ms Accelerometer Z-axis telemetry.
 * Filters lateral movement & typing chatter, firing on 2 sharp Z impulses within 500ms.
 */
export function useDeskDoubleTap({ enabled = true, onDoubleTap }) {
  const [available, setAvailable] = useState(true);
  const [zDelta, setZDelta] = useState(0);
  const [tapState, setTapState] = useState('ARMED'); // 'ARMED' | '1ST TAP' | 'MUTE SENT'
  const [waveTriggerId, setWaveTriggerId] = useState(0);

  const avgXRef = useRef(0);
  const avgYRef = useRef(0);
  const avgZRef = useRef(-1);
  const zDeltaRef = useRef(0);
  const lastUiSyncAtRef = useRef(0);
  const lastCommittedZRef = useRef(0);
  const firstTapAtRef = useRef(0);
  const cooldownUntilRef = useRef(0);
  const resetTimerRef = useRef(null);
  const onDoubleTapRef = useRef(onDoubleTap);

  useEffect(() => {
    onDoubleTapRef.current = onDoubleTap;
  }, [onDoubleTap]);

  const triggerDoubleTap = useCallback(() => {
    cooldownUntilRef.current = Date.now() + 1200;
    firstTapAtRef.current = 0;
    setTapState('MUTE SENT');
    setWaveTriggerId((id) => id + 1);

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});

    if (onDoubleTapRef.current) {
      onDoubleTapRef.current();
    }

    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setTapState('ARMED');
    }, 1400);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let subscription = null;
    let mounted = true;

    (async () => {
      try {
        const isAvail = await Accelerometer.isAvailableAsync();
        if (!mounted) return;
        setAvailable(isAvail);
        if (!isAvail) return;

        Accelerometer.setUpdateInterval(50);
        subscription = Accelerometer.addListener(({ x, y, z }) => {
          const hpX = Math.abs(x - avgXRef.current);
          const hpY = Math.abs(y - avgYRef.current);
          const hpZ = Math.abs(z - avgZRef.current);

          avgXRef.current = avgXRef.current * 0.85 + x * 0.15;
          avgYRef.current = avgYRef.current * 0.85 + y * 0.15;
          avgZRef.current = avgZRef.current * 0.85 + z * 0.15;

          const roundedZ = Number(hpZ.toFixed(2));
          zDeltaRef.current = roundedZ;
          const now = Date.now();
          if (
            now - lastUiSyncAtRef.current >= 350 &&
            Math.abs(roundedZ - lastCommittedZRef.current) >= 0.04
          ) {
            lastUiSyncAtRef.current = now;
            lastCommittedZRef.current = roundedZ;
            setZDelta(roundedZ);
          }

          if (now < cooldownUntilRef.current) return;

          // Typing produces small Z chatter (< 0.18g); picking up phone has large lateral X/Y.
          // Deliberate desk tap produces sharp vertical Z impulse (> 0.34g) with restrained lateral tilt.
          const isVerticalTap = hpZ > 0.34 && hpZ > (hpX + hpY) * 0.9;
          if (!isVerticalTap) return;

          if (firstTapAtRef.current === 0) {
            firstTapAtRef.current = now;
            setTapState('1ST TAP');
            if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
            resetTimerRef.current = setTimeout(() => {
              firstTapAtRef.current = 0;
              setTapState('ARMED');
            }, 540);
          } else {
            const elapsed = now - firstTapAtRef.current;
            if (elapsed >= 90 && elapsed <= 500) {
              triggerDoubleTap();
            } else if (elapsed > 500) {
              firstTapAtRef.current = now;
              setTapState('1ST TAP');
            }
          }
        });
      } catch (_err) {
        if (mounted) setAvailable(false);
      }
    })();

    return () => {
      mounted = false;
      if (subscription) subscription.remove();
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, [enabled, triggerDoubleTap]);

  return {
    available,
    zDelta,
    tapState,
    waveTriggerId,
    simulateDoubleTap: triggerDoubleTap,
  };
}
