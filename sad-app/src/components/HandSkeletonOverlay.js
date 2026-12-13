import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

const RAY_VECTORS = [
  [0, 4],  // Wrist -> Thumb tip
  [0, 8],  // Wrist -> Index tip
  [0, 12], // Wrist -> Middle tip
  [0, 16], // Wrist -> Ring tip
  [0, 20], // Wrist -> Pinky tip
];

const TIP_INDICES = [0, 4, 8, 12, 16, 20];

function LaserRay({ p1, p2, color, thickness = 1.4, opacity = 0.85 }) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return null;
  const angle = Math.atan2(dy, dx);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.rayLine,
        {
          left: midX - len / 2,
          top: midY - thickness / 2,
          width: len,
          height: thickness,
          backgroundColor: color,
          shadowColor: color,
          opacity,
          transform: [{ rotate: `${angle}rad` }],
        },
      ]}
    />
  );
}

/**
 * Minimal 5-Ray Laser Hand Skeleton Overlay for 02 AIR MOUSE.
 * Strictly gated on handDetected === true — returns null whenever no hand is present.
 * Renders only 5 glowing laser ray vectors from Wrist to fingertips,
 * tiny 3px pinpoint tip dots, and a sleek minimal crosshair ring on the Index fingertip.
 */
function HandSkeletonOverlay({
  width,
  height,
  handDetected = false,
  landmarks = null,
  lastGestureLabel = null,
}) {
  const activeColor = useMemo(() => {
    if (!lastGestureLabel) return '#00E5FF';
    if (lastGestureLabel.includes('RIGHT') || lastGestureLabel.includes('DRAG')) {
      return '#FFB300';
    }
    return '#00E5FF';
  }, [lastGestureLabel]);

  const points = useMemo(() => {
    if (!handDetected || !width || !height || !Array.isArray(landmarks) || landmarks.length < 21) {
      return null;
    }
    return landmarks.map((pt) => ({
      x: Math.max(4, Math.min(width - 4, pt[0] * width)),
      y: Math.max(4, Math.min(height - 4, pt[1] * height)),
    }));
  }, [handDetected, width, height, landmarks]);

  if (!handDetected || !points) {
    return null;
  }

  const indexTip = points[8];
  const isGestureActive = Boolean(lastGestureLabel);
  const ringSize = isGestureActive ? 30 : 24;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* 5 clean glowing laser ray lines from Wrist anchor -> 5 fingertips */}
      {RAY_VECTORS.map(([a, b], idx) => (
        <LaserRay
          key={`ray-${idx}`}
          p1={points[a]}
          p2={points[b]}
          color={b === 8 ? activeColor : '#4DB6AC'}
          thickness={b === 8 ? 1.8 : 1.2}
          opacity={b === 8 ? 0.92 : 0.68}
        />
      ))}

      {/* Tiny 3px pinpoint dots at Wrist + 5 fingertips */}
      {TIP_INDICES.map((idx) => {
        const p = points[idx];
        const color = idx === 8 ? activeColor : idx === 0 ? '#8E95A2' : '#4DB6AC';
        return (
          <View
            key={`tip-${idx}`}
            style={[
              styles.pinpointDot,
              {
                left: p.x - 1.5,
                top: p.y - 1.5,
                backgroundColor: color,
                shadowColor: color,
              },
            ]}
          />
        );
      })}

      {/* Sleek minimal crosshair ring on active Index fingertip */}
      <View
        style={[
          styles.reticleRing,
          {
            left: indexTip.x - ringSize / 2,
            top: indexTip.y - ringSize / 2,
            width: ringSize,
            height: ringSize,
            borderRadius: ringSize / 2,
            borderColor: activeColor,
            shadowColor: activeColor,
          },
        ]}
      >
        <View style={[styles.crossH, { backgroundColor: activeColor }]} />
        <View style={[styles.crossV, { backgroundColor: activeColor }]} />
      </View>
    </View>
  );
}

export default React.memo(HandSkeletonOverlay);

const styles = StyleSheet.create({
  rayLine: {
    position: 'absolute',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.85,
    shadowRadius: 4,
    elevation: 3,
  },
  pinpointDot: {
    position: 'absolute',
    width: 3,
    height: 3,
    borderRadius: 1.5,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 3,
    elevation: 4,
  },
  reticleRing: {
    position: 'absolute',
    borderWidth: 1.6,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 6,
    elevation: 5,
  },
  crossH: {
    position: 'absolute',
    width: '125%',
    height: 1.2,
    opacity: 0.8,
  },
  crossV: {
    position: 'absolute',
    width: 1.2,
    height: '125%',
    opacity: 0.8,
  },
});
