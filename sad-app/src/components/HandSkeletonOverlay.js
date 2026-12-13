import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';

const TEAL_BONES = [
  // Thumb
  [0, 1], [1, 2], [2, 3], [3, 4],
  // Wrist -> Index MCP stem
  [0, 5],
  // Middle
  [0, 9], [9, 10], [10, 11], [11, 12],
  // Ring
  [0, 13], [13, 14], [14, 15], [15, 16],
  // Pinky
  [0, 17], [17, 18], [18, 19], [19, 20],
  // Palm triangle & knuckle cross-webbing (Wrist -> Index MCP -> Pinky MCP -> Wrist)
  [5, 9], [9, 13], [13, 17], [5, 17],
];

const ORANGE_INDEX_BONES = [
  [5, 6],
  [6, 7],
  [7, 8],
];

const TEAL_DOT_INDICES = [0, 1, 2, 3, 4, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
const ORANGE_INDEX_INDICES = [5, 6, 7, 8];

function buildFallbackHand21(w, h) {
  const cx = w * 0.52;
  const cy = h * 0.34;
  const wx = w * 0.50;
  const wy = h * 0.84;
  const span = Math.min(w, h) * 0.36;

  return [
    { x: wx, y: wy },                                  // 0 Wrist
    { x: wx - span * 0.24, y: wy - span * 0.16 },      // 1 Thumb CMC
    { x: wx - span * 0.38, y: wy - span * 0.34 },      // 2 Thumb MCP
    { x: wx - span * 0.45, y: wy - span * 0.50 },      // 3 Thumb IP
    { x: wx - span * 0.48, y: wy - span * 0.65 },      // 4 Thumb Tip
    { x: wx - span * 0.14, y: wy - span * 0.46 },      // 5 Index MCP
    { x: cx - span * 0.05, y: cy + span * 0.34 },      // 6 Index PIP
    { x: cx - span * 0.02, y: cy + span * 0.16 },      // 7 Index DIP
    { x: cx, y: cy },                                  // 8 Index Tip
    { x: wx + span * 0.02, y: wy - span * 0.48 },      // 9 Middle MCP
    { x: wx + span * 0.04, y: wy - span * 0.66 },      // 10 Middle PIP
    { x: wx + span * 0.05, y: wy - span * 0.56 },      // 11 Middle DIP
    { x: wx + span * 0.05, y: wy - span * 0.46 },      // 12 Middle Tip
    { x: wx + span * 0.16, y: wy - span * 0.44 },      // 13 Ring MCP
    { x: wx + span * 0.18, y: wy - span * 0.59 },      // 14 Ring PIP
    { x: wx + span * 0.18, y: wy - span * 0.49 },      // 15 Ring DIP
    { x: wx + span * 0.17, y: wy - span * 0.40 },      // 16 Ring Tip
    { x: wx + span * 0.29, y: wy - span * 0.38 },      // 17 Pinky MCP
    { x: wx + span * 0.32, y: wy - span * 0.50 },      // 18 Pinky PIP
    { x: wx + span * 0.30, y: wy - span * 0.42 },      // 19 Pinky DIP
    { x: wx + span * 0.28, y: wy - span * 0.34 },      // 20 Pinky Tip
  ];
}

function BoneSegment({ p1, p2, color, thickness = 1.8, opacity = 0.88, dashed = false }) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1.5) return null;
  const angle = Math.atan2(dy, dx);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;

  return (
    <View
      pointerEvents="none"
      style={[
        styles.bone,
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
 * Classic Face Corner Brackets + 21-Point Teal/Orange Hand Skeleton + Gold/Orange Pinch Sniper Scope.
 * Strictly hidden (returns null) when handDetected === false so zero phantom crosshair floats.
 */
function HandSkeletonOverlay({
  width,
  height,
  handDetected = false,
  landmarks = null,
  pinchActive = false,
  faceBox = null,
  showFaceBrackets = true,
  alertMode = false,
}) {
  const points = useMemo(() => {
    if (!handDetected || !width || !height) return null;
    if (Array.isArray(landmarks) && landmarks.length === 21) {
      return landmarks.map((pt) => ({
        x: Math.max(4, Math.min(width - 4, pt[0] * width)),
        y: Math.max(4, Math.min(height - 4, pt[1] * height)),
      }));
    }
    return buildFallbackHand21(width, height);
  }, [handDetected, width, height, landmarks]);

  const isPinching = useMemo(() => {
    if (!handDetected || !points) return false;
    if (pinchActive) return true;
    if (Array.isArray(landmarks) && landmarks.length === 21) {
      const distNorm = Math.hypot(
        landmarks[4][0] - landmarks[8][0],
        landmarks[4][1] - landmarks[8][1]
      );
      return distNorm < 0.058;
    }
    return false;
  }, [handDetected, points, pinchActive, landmarks]);

  if (!handDetected || !points || !width || !height) {
    return null;
  }

  const fb = faceBox || { x1: 0.24, y1: 0.14, x2: 0.76, y2: 0.72 };
  const bx1 = Math.max(12, fb.x1 * width);
  const by1 = Math.max(12, fb.y1 * height);
  const bx2 = Math.min(width - 12, fb.x2 * width);
  const by2 = Math.min(height - 12, fb.y2 * height);
  const bw = Math.max(48, bx2 - bx1);
  const bh = Math.max(48, by2 - by1);
  const bracketColor = alertMode ? '#E57373' : '#22d3ee';

  const pinchPoint = {
    x: (points[4].x + points[8].x) / 2,
    y: (points[4].y + points[8].y) / 2,
  };

  const OUTER_R = 21; // 42x42 outer dashed ring
  const INNER_R = 9;  // 18x18 inner glowing orange target ring
  const BAR_LEN = 12;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* 1. Cyan L-shaped corner brackets framing the detected face area */}
      {showFaceBrackets && (
        <View
          style={[
            styles.faceBox,
            { left: bx1, top: by1, width: bw, height: bh },
          ]}
        >
          <View style={[styles.corner, styles.cornerTL, { borderColor: bracketColor }]} />
          <View style={[styles.corner, styles.cornerTR, { borderColor: bracketColor }]} />
          <View style={[styles.corner, styles.cornerBL, { borderColor: bracketColor }]} />
          <View style={[styles.corner, styles.cornerBR, { borderColor: bracketColor }]} />
        </View>
      )}

      {/* 2. Thin teal/cyan (#2dd4bf) hand bone lines & palm triangle */}
      {TEAL_BONES.map(([a, b], idx) => (
        <BoneSegment
          key={`tb-${idx}`}
          p1={points[a]}
          p2={points[b]}
          color="#2dd4bf"
          thickness={1.8}
          opacity={0.86}
        />
      ))}

      {/* 3. Thicker bright orange/amber (#f59e0b) Index finger bone chain (MCP -> Tip) */}
      {ORANGE_INDEX_BONES.map(([a, b], idx) => (
        <BoneSegment
          key={`ob-${idx}`}
          p1={points[a]}
          p2={points[b]}
          color="#f59e0b"
          thickness={3.2}
          opacity={0.98}
        />
      ))}

      {/* 4. Small teal joint dots on Wrist / Thumb / Middle / Ring / Pinky */}
      {TEAL_DOT_INDICES.map((idx) => {
        const p = points[idx];
        return (
          <View
            key={`td-${idx}`}
            style={[
              styles.tealDot,
              { left: p.x - 2.5, top: p.y - 2.5 },
            ]}
          />
        );
      })}

      {/* 5. Four larger bright orange (#f59e0b) Index joint circles with dark outlines */}
      {ORANGE_INDEX_INDICES.map((idx) => {
        const p = points[idx];
        const size = idx === 8 ? 11 : 9.5;
        return (
          <View
            key={`od-${idx}`}
            style={[
              styles.orangeDot,
              {
                left: p.x - size / 2,
                top: p.y - size / 2,
                width: size,
                height: size,
                borderRadius: size / 2,
              },
            ]}
          />
        );
      })}

      {/* 6. Gold/Orange (#f59e0b) Tactical Sniper Scope when Thumb & Index finger touch */}
      {isPinching && (
        <>
          {/* Subtle dashed orange ray-trace guide line from Wrist to Pinch point */}
          <BoneSegment
            p1={points[0]}
            p2={pinchPoint}
            color="#f59e0b"
            thickness={1.8}
            opacity={0.78}
            dashed={true}
          />

          {/* Outer segmented/dashed circle (#f59e0b) */}
          <View
            style={[
              styles.scopeOuterRing,
              {
                left: pinchPoint.x - OUTER_R,
                top: pinchPoint.y - OUTER_R,
              },
            ]}
          />

          {/* Inner glowing orange target ring */}
          <View
            style={[
              styles.scopeInnerRing,
              {
                left: pinchPoint.x - INNER_R,
                top: pinchPoint.y - INNER_R,
              },
            ]}
          />

          {/* 4 bold gold/orange cardinal crosshair bars (top, bottom, left, right) */}
          <View
            style={[
              styles.scopeBarV,
              { left: pinchPoint.x - 1.5, top: pinchPoint.y - OUTER_R - BAR_LEN },
            ]}
          />
          <View
            style={[
              styles.scopeBarV,
              { left: pinchPoint.x - 1.5, top: pinchPoint.y + OUTER_R },
            ]}
          />
          <View
            style={[
              styles.scopeBarH,
              { left: pinchPoint.x - OUTER_R - BAR_LEN, top: pinchPoint.y - 1.5 },
            ]}
          />
          <View
            style={[
              styles.scopeBarH,
              { left: pinchPoint.x + OUTER_R, top: pinchPoint.y - 1.5 },
            ]}
          />
        </>
      )}
    </View>
  );
}

export default React.memo(HandSkeletonOverlay);

const styles = StyleSheet.create({
  faceBox: {
    position: 'absolute',
  },
  corner: {
    position: 'absolute',
    width: 18,
    height: 18,
  },
  cornerTL: { top: 0, left: 0, borderTopWidth: 2.5, borderLeftWidth: 2.5 },
  cornerTR: { top: 0, right: 0, borderTopWidth: 2.5, borderRightWidth: 2.5 },
  cornerBL: { bottom: 0, left: 0, borderBottomWidth: 2.5, borderLeftWidth: 2.5 },
  cornerBR: { bottom: 0, right: 0, borderBottomWidth: 2.5, borderRightWidth: 2.5 },
  bone: {
    position: 'absolute',
  },
  tealDot: {
    position: 'absolute',
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#2dd4bf',
    borderWidth: 1,
    borderColor: '#0B1114',
  },
  orangeDot: {
    position: 'absolute',
    backgroundColor: '#f59e0b',
    borderWidth: 1.5,
    borderColor: '#13161C',
    elevation: 4,
  },
  scopeOuterRing: {
    position: 'absolute',
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 2,
    borderColor: '#f59e0b',
    borderStyle: 'dashed',
  },
  scopeInnerRing: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#f59e0b',
    backgroundColor: 'rgba(245, 158, 11, 0.25)',
    shadowColor: '#f59e0b',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 8,
    elevation: 6,
  },
  scopeBarV: {
    position: 'absolute',
    width: 3,
    height: 12,
    backgroundColor: '#f59e0b',
    borderRadius: 1,
  },
  scopeBarH: {
    position: 'absolute',
    width: 12,
    height: 3,
    backgroundColor: '#f59e0b',
    borderRadius: 1,
  },
});
