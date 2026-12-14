import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { articulateHand21 } from '../utils/handSkeletonKinematics';

const CYAN_BONES = [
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
  // Palm webbing (Wrist -> Index MCP -> Pinky MCP -> Wrist)
  [5, 9], [9, 13], [13, 17], [5, 17],
];

const AMBER_INDEX_BONES = [
  [5, 6],
  [6, 7],
  [7, 8],
];

// Hollow cyber-rings on MCP/PIP/DIP joints (non-index fingers)
const HOLLOW_CYAN_JOINTS = [1, 2, 3, 9, 10, 11, 13, 14, 15, 17, 18, 19];
const CYAN_TIP_JOINTS = [4, 12, 16, 20];
const AMBER_INDEX_JOINTS = [5, 6, 7];

function DualBoneSegment({
  p1,
  p2,
  coreColor,
  glowColor,
  coreThickness = 2.0,
  glowThickness = 5.5,
  dashed = false,
}) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1.5) return null;
  const angle = Math.atan2(dy, dx);
  const midX = (p1.x + p2.x) / 2;
  const midY = (p1.y + p2.y) / 2;

  return (
    <>
      {!dashed && (
        <View
          pointerEvents="none"
          style={[
            styles.bone,
            {
              left: midX - len / 2,
              top: midY - glowThickness / 2,
              width: len,
              height: glowThickness,
              borderRadius: glowThickness / 2,
              backgroundColor: glowColor,
              opacity: 0.24,
              transform: [{ rotate: `${angle}rad` }],
            },
          ]}
        />
      )}
      <View
        pointerEvents="none"
        style={[
          styles.bone,
          {
            left: midX - len / 2,
            top: midY - coreThickness / 2,
            width: len,
            height: coreThickness,
            borderRadius: coreThickness / 2,
            backgroundColor: dashed ? 'transparent' : coreColor,
            borderStyle: dashed ? 'dashed' : 'solid',
            borderTopWidth: dashed ? coreThickness : 0,
            borderColor: coreColor,
            opacity: dashed ? 0.85 : 0.96,
            transform: [{ rotate: `${angle}rad` }],
          },
        ]}
      />
    </>
  );
}

/**
 * Upgraded 21-Point Tactical Hand Skeleton UI:
 * - Dual-layer glowing neon cyan (#2dd4bf) bone segments & hollow cyber-rings on MCP/PIP/DIP joints
 * - Luminous amber-gold (#f59e0b) Index Finger trajectory beam (5->6->7->8) + live coordinate reticle at node 8
 * - Gold tactical sniper scope (+ crosshairs + segmented ring) when Thumb (4) and Index (8) pinch
 * - Strictly hidden (returns null) when handDetected === false
 */
function HandSkeletonOverlay({
  width,
  height,
  handDetected = false,
  landmarks = null,
  pinchActive = false,
  alertMode = false,
}) {
  const normLandmarks = useMemo(() => {
    if (!handDetected) return null;
    if (Array.isArray(landmarks) && landmarks.length === 21) {
      return landmarks;
    }
    return articulateHand21({ palmX: 0.52, palmY: 0.56, side: 'Right' });
  }, [handDetected, landmarks]);

  const points = useMemo(() => {
    if (!handDetected || !normLandmarks || !width || !height) return null;
    return normLandmarks.map((pt) => ({
      x: Math.max(4, Math.min(width - 4, pt[0] * width)),
      y: Math.max(4, Math.min(height - 4, pt[1] * height)),
    }));
  }, [handDetected, normLandmarks, width, height]);

  const isPinching = useMemo(() => {
    if (!handDetected || !normLandmarks) return false;
    if (pinchActive) return true;
    const distNorm = Math.hypot(
      normLandmarks[4][0] - normLandmarks[8][0],
      normLandmarks[4][1] - normLandmarks[8][1]
    );
    return distNorm < 0.058;
  }, [handDetected, normLandmarks, pinchActive]);

  if (!handDetected || !points || !normLandmarks || !width || !height) {
    return null;
  }

  const cyanCore = alertMode ? '#E57373' : '#2dd4bf';
  const wristPt = points[0];
  const tipPt = points[8];
  const tipNormX = normLandmarks[8][0];
  const tipNormY = normLandmarks[8][1];

  const pinchPoint = {
    x: (points[4].x + points[8].x) / 2,
    y: (points[4].y + points[8].y) / 2,
  };

  const OUTER_R = 21; // 42x42 segmented scope ring
  const INNER_R = 9;  // 18x18 inner target ring
  const BAR_LEN = 12;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* 1. Dual-layer glowing neon cyan (#2dd4bf) hand bone segments */}
      {CYAN_BONES.map(([a, b], idx) => (
        <DualBoneSegment
          key={`cb-${idx}`}
          p1={points[a]}
          p2={points[b]}
          coreColor={cyanCore}
          glowColor={cyanCore}
          coreThickness={2.0}
          glowThickness={5.5}
        />
      ))}

      {/* 2. Luminous amber-gold (#f59e0b) Index Finger trajectory beam (nodes 5 -> 6 -> 7 -> 8) */}
      {AMBER_INDEX_BONES.map(([a, b], idx) => (
        <DualBoneSegment
          key={`ab-${idx}`}
          p1={points[a]}
          p2={points[b]}
          coreColor="#f59e0b"
          glowColor="#f59e0b"
          coreThickness={3.4}
          glowThickness={7.5}
        />
      ))}

      {/* 3. Wrist hub cyber-ring (node 0) */}
      <View
        style={[
          styles.wristHub,
          { left: wristPt.x - 5.5, top: wristPt.y - 5.5, borderColor: cyanCore },
        ]}
      />

      {/* 4. Hollow cyber-rings on MCP / PIP / DIP joints */}
      {HOLLOW_CYAN_JOINTS.map((idx) => {
        const p = points[idx];
        return (
          <View
            key={`hr-${idx}`}
            style={[
              styles.hollowJoint,
              { left: p.x - 3.5, top: p.y - 3.5, borderColor: cyanCore },
            ]}
          />
        );
      })}

      {/* 5. Solid neon cyan fingertip caps (Thumb 4, Middle 12, Ring 16, Pinky 20) */}
      {CYAN_TIP_JOINTS.map((idx) => {
        const p = points[idx];
        return (
          <View
            key={`ct-${idx}`}
            style={[
              styles.cyanTipDot,
              { left: p.x - 3, top: p.y - 3, backgroundColor: cyanCore },
            ]}
          />
        );
      })}

      {/* 6. Amber-gold hollow cyber-rings on Index nodes 5, 6, 7 */}
      {AMBER_INDEX_JOINTS.map((idx) => {
        const p = points[idx];
        return (
          <View
            key={`aj-${idx}`}
            style={[
              styles.amberJoint,
              { left: p.x - 4.5, top: p.y - 4.5 },
            ]}
          />
        );
      })}

      {/* 7. Live Index Fingertip (node 8) Coordinate Reticle */}
      <View style={[styles.tipReticleRing, { left: tipPt.x - 9, top: tipPt.y - 9 }]}>
        <View style={styles.tipReticleCore} />
      </View>
      <View
        style={[
          styles.tipCoordPill,
          {
            left: Math.min(Math.max(6, tipPt.x + 12), Math.max(6, width - 68)),
            top: Math.max(26, tipPt.y - 10),
          },
        ]}
      >
        <Text style={styles.tipCoordText}>
          {tipNormX.toFixed(2)},{tipNormY.toFixed(2)}
        </Text>
      </View>

      {/* 8. Gold Tactical Sniper Scope when Thumb tip (4) & Index tip (8) pinch */}
      {isPinching && (
        <>
          <DualBoneSegment
            p1={points[0]}
            p2={pinchPoint}
            coreColor="#f59e0b"
            glowColor="#f59e0b"
            coreThickness={1.8}
            dashed={true}
          />

          <View
            style={[
              styles.scopeOuterRing,
              {
                left: pinchPoint.x - OUTER_R,
                top: pinchPoint.y - OUTER_R,
              },
            ]}
          />

          <View
            style={[
              styles.scopeInnerRing,
              {
                left: pinchPoint.x - INNER_R,
                top: pinchPoint.y - INNER_R,
              },
            ]}
          />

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
  bone: {
    position: 'absolute',
  },
  wristHub: {
    position: 'absolute',
    width: 11,
    height: 11,
    borderRadius: 5.5,
    borderWidth: 2,
    backgroundColor: '#0B1114',
  },
  hollowJoint: {
    position: 'absolute',
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.6,
    backgroundColor: '#0B1114',
  },
  cyanTipDot: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: '#0B1114',
  },
  amberJoint: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 2,
    borderColor: '#f59e0b',
    backgroundColor: '#13161C',
  },
  tipReticleRing: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.8,
    borderColor: '#f59e0b',
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipReticleCore: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: '#f59e0b',
  },
  tipCoordPill: {
    position: 'absolute',
    backgroundColor: 'rgba(19, 22, 28, 0.86)',
    borderWidth: 1,
    borderColor: '#f59e0b',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  tipCoordText: {
    color: '#f59e0b',
    fontSize: 7.5,
    fontFamily: 'monospace',
    fontWeight: '900',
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
