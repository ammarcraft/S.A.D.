import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

// Standard MediaPipe 21-Point Hand Skeleton Chains & Palm Cross-Webbing
const FINGER_CHAINS = [
  [0, 1, 2, 3, 4],     // Thumb
  [0, 5, 6, 7, 8],     // Index
  [0, 9, 10, 11, 12],  // Middle
  [0, 13, 14, 15, 16], // Ring
  [0, 17, 18, 19, 20], // Pinky
];

const PALM_WEBBING = [
  [5, 9],
  [9, 13],
  [13, 17],
  [0, 5],
  [0, 17],
  [1, 5],
];

const RAY_VECTORS = [
  [0, 4],
  [0, 8],
  [0, 12],
  [0, 16],
  [0, 20],
];

const FINGERTIPS = new Set([4, 8, 12, 16, 20]);
const KNUCKLES = new Set([1, 5, 9, 13, 17]);

/**
 * Generates an articulated 21-point hand skeleton anchored on the active Index tip (cx, cy)
 * so ray-tracing vectors and cross-webbing stay visible & responsive even during touch fallback or warmup.
 */
function buildArticulatedHand21(cx, cy, w, h, gestureLabel) {
  const isClickOrDrag = Boolean(
    gestureLabel && (gestureLabel.includes('CLICK') || gestureLabel.includes('DRAG'))
  );
  const isRightClick = Boolean(gestureLabel && gestureLabel.includes('RIGHT'));
  const isTabNext = Boolean(gestureLabel && gestureLabel.includes('TAB_NEXT'));
  const isTabPrev = Boolean(gestureLabel && gestureLabel.includes('TAB_PREV'));

  const wx = cx * 0.55 + w * 0.5 * 0.45 + (isTabNext ? 14 : isTabPrev ? -14 : 6);
  const wy = Math.min(h - 14, Math.max(cy + 68, cy + h * 0.38));

  const span = Math.max(54, Math.min(w, h) * 0.34);
  const ux = (cx - wx) / Math.max(1, Math.hypot(cx - wx, cy - wy));
  const uy = (cy - wy) / Math.max(1, Math.hypot(cx - wx, cy - wy));
  // Perpendicular vector (to the right of wrist->index axis)
  const px = -uy;
  const py = ux;

  const pt = (fwd, lat) => ({
    x: Math.max(6, Math.min(w - 6, wx + ux * fwd + px * lat)),
    y: Math.max(6, Math.min(h - 6, wy + uy * fwd + py * lat)),
  });

  const idxDist = Math.hypot(cx - wx, cy - wy);
  const thumbPinchFactor = isClickOrDrag ? 0.45 : 1.0;
  const pinkyCurl = isRightClick ? 0.55 : 0.72;

  const pts = new Array(21);
  pts[0] = { x: wx, y: wy };

  // Thumb (1 -> 4)
  pts[1] = pt(span * 0.16, -span * 0.24);
  pts[2] = pt(span * 0.34, -span * 0.36 * thumbPinchFactor);
  pts[3] = pt(span * 0.52, -span * 0.34 * thumbPinchFactor);
  pts[4] = isClickOrDrag
    ? { x: cx - 7, y: cy + 7 }
    : pt(span * 0.68, -span * 0.28);

  // Index (5 -> 8) — terminates right on active cursor (cx, cy)
  const idxMcqDist = Math.min(span * 0.48, idxDist * 0.48);
  pts[5] = pt(idxMcqDist, -span * 0.12);
  pts[6] = {
    x: pts[5].x + (cx - pts[5].x) * 0.42,
    y: pts[5].y + (cy - pts[5].y) * 0.42,
  };
  pts[7] = {
    x: pts[5].x + (cx - pts[5].x) * 0.74,
    y: pts[5].y + (cy - pts[5].y) * 0.74,
  };
  pts[8] = { x: cx, y: cy };

  // Middle (9 -> 12)
  pts[9] = pt(span * 0.46, span * 0.04);
  pts[10] = pt(span * 0.62, span * 0.05);
  pts[11] = pt(span * 0.54, span * 0.06);
  pts[12] = pt(span * 0.44, span * 0.06);

  // Ring (13 -> 16)
  pts[13] = pt(span * 0.43, span * 0.18);
  pts[14] = pt(span * 0.56, span * 0.19);
  pts[15] = pt(span * 0.48, span * 0.19);
  pts[16] = pt(span * 0.39, span * 0.19);

  // Pinky (17 -> 20)
  pts[17] = pt(span * 0.38, span * 0.31);
  pts[18] = pt(span * 0.52 * pinkyCurl + span * 0.18, span * 0.32 * pinkyCurl);
  pts[19] = pt(span * 0.46 * pinkyCurl + span * 0.16, span * 0.30 * pinkyCurl);
  pts[20] = pt(span * 0.38 * pinkyCurl + span * 0.14, span * 0.28 * pinkyCurl);

  return pts;
}

function SegmentLine({ p1, p2, color, thickness = 1.6, opacity = 0.85, dashed = false }) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;
  const angle = Math.atan2(dy, dx);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.segLine,
        {
          left: midX - len / 2,
          top: midY - thickness / 2,
          width: len,
          height: thickness,
          backgroundColor: dashed ? 'transparent' : color,
          borderStyle: dashed ? 'dashed' : 'solid',
          borderTopWidth: dashed ? thickness : 0,
          borderColor: color,
          opacity,
          transform: [{ rotate: `${angle}rad` }],
        },
      ]}
    />
  );
}

/**
 * Pure React Native View 21-Landmark Hand Skeleton & Ray-Tracing Overlay for 02 AIR MOUSE.
 * Zero extra native dependencies.
 */
function HandSkeletonOverlay({
  width,
  height,
  landmarks = null,
  cursor = null,
  lastGestureLabel = null,
  hasLiveHand = false,
}) {
  const activeColor = useMemo(() => {
    if (!lastGestureLabel) return '#00E5FF';
    if (lastGestureLabel.includes('RIGHT') || lastGestureLabel.includes('DRAG')) {
      return '#FFB300';
    }
    return '#00E5FF';
  }, [lastGestureLabel]);

  const points = useMemo(() => {
    if (!width || !height) return [];

    if (Array.isArray(landmarks) && landmarks.length === 21) {
      return landmarks.map((pt) => ({
        x: Math.max(4, Math.min(width - 4, pt[0] * width)),
        y: Math.max(4, Math.min(height - 4, pt[1] * height)),
      }));
    }

    const cx = cursor ? cursor.x * width : width * 0.52;
    const cy = cursor ? cursor.y * height : height * 0.42;
    return buildArticulatedHand21(cx, cy, width, height, lastGestureLabel);
  }, [width, height, landmarks, cursor, lastGestureLabel]);

  if (points.length !== 21) return null;

  const indexTip = points[8];
  const isGestureActive = Boolean(lastGestureLabel);
  const reticleSize = isGestureActive ? 38 : 30;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* 1. 5 Ray-Tracing Finger Vector Lines radiating from Wrist -> Fingertips */}
      {RAY_VECTORS.map(([a, b], idx) => (
        <SegmentLine
          key={`ray-${idx}`}
          p1={points[a]}
          p2={points[b]}
          color={b === 8 ? activeColor : '#4DB6AC'}
          thickness={1.1}
          opacity={b === 8 ? 0.55 : 0.28}
          dashed
        />
      ))}

      {/* 2. Palm Cross-Webbing Lines between Knuckles */}
      {PALM_WEBBING.map(([a, b], idx) => (
        <SegmentLine
          key={`palm-${idx}`}
          p1={points[a]}
          p2={points[b]}
          color="#4DB6AC"
          thickness={1.5}
          opacity={hasLiveHand ? 0.85 : 0.62}
        />
      ))}

      {/* 3. Multi-Joint Finger Skeleton Chains (Wrist -> MCP -> PIP -> DIP -> Tip) */}
      {FINGER_CHAINS.map((chain, fIdx) =>
        chain.slice(0, -1).map((jointA, sIdx) => {
          const jointB = chain[sIdx + 1];
          const isIndexFinger = fIdx === 1;
          return (
            <SegmentLine
              key={`bone-${fIdx}-${sIdx}`}
              p1={points[jointA]}
              p2={points[jointB]}
              color={isIndexFinger ? activeColor : '#4DB6AC'}
              thickness={isIndexFinger ? 2.2 : 1.7}
              opacity={isIndexFinger ? 0.95 : hasLiveHand ? 0.88 : 0.68}
            />
          );
        })
      )}

      {/* 4. 21 Glowing Landmark Joint Dots */}
      {points.map((p, idx) => {
        const isIndexTip = idx === 8;
        const isThumbTip = idx === 4;
        const isTip = FINGERTIPS.has(idx);
        const isKnuckle = KNUCKLES.has(idx);
        const dotSize = isIndexTip ? 9 : isThumbTip ? 8 : isTip ? 7 : isKnuckle || idx === 0 ? 6 : 4.5;
        const dotColor = isIndexTip
          ? activeColor
          : isThumbTip
          ? '#FFB300'
          : isTip
          ? '#E6E8EC'
          : '#4DB6AC';

        return (
          <View
            key={`node-${idx}`}
            style={[
              styles.jointDot,
              {
                left: p.x - dotSize / 2,
                top: p.y - dotSize / 2,
                width: dotSize,
                height: dotSize,
                borderRadius: dotSize / 2,
                backgroundColor: dotColor,
                shadowColor: dotColor,
              },
            ]}
          />
        );
      })}

      {/* 5. Bright Cyan/Amber Laser Target Reticle on Active Index Fingertip (Landmark 8) */}
      <View
        style={[
          styles.reticleBox,
          {
            left: indexTip.x - reticleSize / 2,
            top: indexTip.y - reticleSize / 2,
            width: reticleSize,
            height: reticleSize,
            borderRadius: reticleSize / 2,
            borderColor: activeColor,
            shadowColor: activeColor,
          },
        ]}
      >
        <View style={[styles.crossH, { backgroundColor: activeColor }]} />
        <View style={[styles.crossV, { backgroundColor: activeColor }]} />
        <View
          style={[
            styles.innerRing,
            {
              borderColor: activeColor,
              backgroundColor:
                activeColor === '#FFB300'
                  ? 'rgba(255, 179, 0, 0.22)'
                  : 'rgba(0, 229, 255, 0.20)',
            },
          ]}
        />
      </View>
    </View>
  );
}

export default React.memo(HandSkeletonOverlay);

const styles = StyleSheet.create({
  segLine: {
    position: 'absolute',
  },
  jointDot: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: '#13161C',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 4,
    elevation: 4,
  },
  reticleBox: {
    position: 'absolute',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 8,
    elevation: 6,
  },
  crossH: {
    position: 'absolute',
    width: '130%',
    height: 1.5,
    opacity: 0.85,
  },
  crossV: {
    position: 'absolute',
    width: 1.5,
    height: '130%',
    opacity: 0.85,
  },
  innerRing: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
  },
});
