import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

const PRIVACY_ACCESS_KEY = '@sad_master_privacy_access_v1';

const PrivacyContext = createContext({
  isAccessEnabled: false,
  hydrated: false,
  accessChangeSeq: 0,
  lastChangedAt: 0,
  setAccessEnabled: () => {},
  toggleAccess: () => {},
});

/**
 * Centralized Master Privacy Kill-Switch ("PHONE ACCESS: ON / OFF").
 * Defaults to false on fresh install until the user explicitly turns it ON.
 */
export function PrivacyProvider({ children }) {
  const [isAccessEnabled, setIsAccessEnabledState] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [accessChangeSeq, setAccessChangeSeq] = useState(0);
  const [lastChangedAt, setLastChangedAt] = useState(0);

  const isAccessRef = useRef(false);
  isAccessRef.current = isAccessEnabled;

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const stored = await AsyncStorage.getItem(PRIVACY_ACCESS_KEY);
        if (!mounted) return;
        const enabled = stored === 'true';
        isAccessRef.current = enabled;
        setIsAccessEnabledState(enabled);
      } catch (_e) {
        // Safe local state fallback on AsyncStorage error
      } finally {
        if (mounted) setHydrated(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const setAccessEnabled = useCallback((nextValue) => {
    const target = Boolean(nextValue);
    if (isAccessRef.current === target) return;

    isAccessRef.current = target;
    setIsAccessEnabledState(target);
    setAccessChangeSeq((seq) => seq + 1);
    setLastChangedAt(Date.now());

    Haptics.notificationAsync(
      target
        ? Haptics.NotificationFeedbackType.Success
        : Haptics.NotificationFeedbackType.Warning
    ).catch(() => {});

    AsyncStorage.setItem(PRIVACY_ACCESS_KEY, target ? 'true' : 'false').catch(() => {});
  }, []);

  const toggleAccess = useCallback(() => {
    setAccessEnabled(!isAccessRef.current);
  }, [setAccessEnabled]);

  const value = useMemo(
    () => ({
      isAccessEnabled,
      hydrated,
      accessChangeSeq,
      lastChangedAt,
      setAccessEnabled,
      toggleAccess,
    }),
    [isAccessEnabled, hydrated, accessChangeSeq, lastChangedAt, setAccessEnabled, toggleAccess]
  );

  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
}

export function usePrivacy() {
  return useContext(PrivacyContext);
}
