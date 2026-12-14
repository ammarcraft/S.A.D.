import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

// 14 anatomical landmarks connected by real-time facial topology triangulation edges
const TRIANGULATION_EDGES = [
  // Cranial crown & temple arch (0:Forehead, 1:L-Temple, 2:R-Temple)
  [0, 1], [0, 2], [1, 2],
  // Eye-socket frame (3:L-OuterEye, 4:L-InnerEye, 5:R-InnerEye, 6:R-OuterEye)
  [1, 3], [0, 3], [0, 4], [0, 5], [0, 6], [2, 6],
  [3, 4], [4, 5], [5, 6],
  // Nose-bridge & nasal tip pyramid (7:NoseBridge, 8:NoseTip)
  [0, 7], [4, 7], [5, 7], [7, 8], [4, 8], [5, 8],
  // Cheekbone triangulation (9:L-Cheek, 10:R-Cheek)
  [1, 9], [3, 9], [4, 9], [7, 9], [8, 9],
  [2, 10], [6, 10], [5, 10], [7, 10], [8, 10],
  // Jawline & chin apex convergence (11:L-Jaw, 12:R-Jaw, 13:ChinApex)
  [1, 11], [9, 11], [8, 11],
  [2, 12], [10, 12], [8, 12],
  [9, 13], [10, 13], [8, 13], [11, 13], [12, 13],
];

const NOSE_EYE_INDICES = new Set([4, 5, 7, 8]);

function RayEdge({ p1, p2, color, thickness = 1.3, opacity = 0.78, dashed = false }) {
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
        styles.ray,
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
 * 3-Phase Futuristic Facial Topology Scanner & Dynamic 14-Node Mesh:
 * - Phase A (Laser Sweep): Glowing cyan horizontal scanline + soft trail sweeps faceBox
 * - Phase B (Sequential Ignition): 14 anatomical nodes ignite 1-by-1 every 65ms with pulsing rings
 * - Phase C (Live 3D Tracking): Dynamically tracks faceBox scale, center & live yawOffset parallax
 * Strictly hidden (returns null) when visible === false.
 */
function FaceRayTraceOverlay({
  width,
  height,
  visible = false,
  faceBox = null,
  yawOffset = 0,
  direction = null, // 'RIGHT' | 'LEFT' | null
  locked = false,
  mismatch = false,
  scanKey = '',
}) {
  const [ignitedCount, setIgnitedCount] = useState(0);
  const [laserDone, setLaserDone] = useState(false);
  const laserProg = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(0)).current;

  // Trigger 3-Phase Lock-On Animation whenever a face enters frame or stage resets
  useEffect(() => {
    if (!visible) {
      setIgnitedCount(0);
      setLaserDone(false);
      laserProg.setValue(0);
      return;
    }

    setIgnitedCount(0);
    setLaserDone(false);
    laserProg.setValue(0);

    // Phase A: Top-to-bottom cyan horizontal laser sweep (420ms)
    const sweepAnim = Animated.timing(laserProg, {
      toValue: 1,
      duration: 420,
      useNativeDriver: true,
    });
    sweepAnim.start(() => {
      setLaserDone(true);
    });

    // Phase B: Sequential 14-node ignition, one node every 65ms
    let current = 0;
    const nodeTimer = setInterval(() => {
      current += 1;
      setIgnitedCount(current);
      if (current >= 14) {
        clearInterval(nodeTimer);
      }
    }, 65);

    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1, duration: 480, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 0, duration: 480, useNativeDriver: true }),
      ])
    );
    pulseLoop.start();

    return () => {
      clearInterval(nodeTimer);
      sweepAnim.stop();
      pulseLoop.stop();
    };
  }, [visible, scanKey, laserProg, pulseAnim]);

  const mesh = useMemo(() => {
    if (!visible || !width || !height) return null;
    const fb = faceBox || { x1: 0.28, y1: 0.14, x2: 0.72, y2: 0.84 };
    const bx1 = Math.max(10, fb.x1 * width);
    const by1 = Math.max(10, fb.y1 * height);
    const bx2 = Math.min(width - 10, fb.x2 * width);
    const by2 = Math.min(height - 10, fb.y2 * height);
    const bw = Math.max(64, bx2 - bx1);
    const bh = Math.max(76, by2 - by1);

    // Live 3D perspective yaw parallax (driven by live yawOffset, plus gentle pose hint only if yaw near 0)
    const liveYaw = Math.max(-0.45, Math.min(0.45, Number(yawOffset) || 0));
    const px = (baseX, depthW) => {
      const shifted = baseX + liveYaw * depthW;
      return bx1 + Math.max(0.06, Math.min(0.94, shifted)) * bw;
    };
    const py = (baseY) => by1 + baseY * bh;

    // 14 Anatomical Facial Landmarks with 3D depth parallax weights
    const nodes = [
      { key: 'forehead', x: px(0.50, 0.16), y: py(0.11) },       // 0 Forehead Crown
      { key: 'lTemple', x: px(0.17, -0.06), y: py(0.24) },       // 1 Left Temple
      { key: 'rTemple', x: px(0.83, -0.06), y: py(0.24) },       // 2 Right Temple
      { key: 'lEyeOut', x: px(0.27, 0.08), y: py(0.35) },        // 3 Left Outer Eye Corner
      { key: 'lEyeIn', x: px(0.41, 0.18), y: py(0.36) },         // 4 Left Inner Eye Corner
      { key: 'rEyeIn', x: px(0.59, 0.18), y: py(0.36) },         // 5 Right Inner Eye Corner
      { key: 'rEyeOut', x: px(0.73, 0.08), y: py(0.35) },        // 6 Right Outer Eye Corner
      { key: 'noseBridge', x: px(0.50, 0.24), y: py(0.40) },     // 7 Nose Bridge
      { key: 'noseTip', x: px(0.50, 0.34), y: py(0.55) },        // 8 Nose Tip
      { key: 'lCheek', x: px(0.23, 0.06), y: py(0.54) },         // 9 Left Cheekbone
      { key: 'rCheek', x: px(0.77, 0.06), y: py(0.54) },         // 10 Right Cheekbone
      { key: 'lJaw', x: px(0.26, -0.05), y: py(0.74) },          // 11 Left Jaw Angle
      { key: 'rJaw', x: px(0.74, -0.05), y: py(0.74) },          // 12 Right Jaw Angle
      { key: 'chin', x: px(0.50, 0.18), y: py(0.89) },           // 13 Chin Apex
    ];

    return { bx1, by1, bw, bh, nodes };
  }, [visible, width, height, faceBox, yawOffset]);

  if (!visible || !mesh) {
    return null;
  }

  const rayColor = mismatch ? '#ef4444' : locked ? '#10b981' : '#22d3ee';
  const pulseScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.65],
  });
  const pulseOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.85, 0.18],
  });
  const laserTranslateY = laserProg.interpolate({
    inputRange: [0, 1],
    outputRange: [0, mesh.bh],
  });

  const arrowText =
    direction === 'RIGHT' ? '>>> TURN RIGHT' : direction === 'LEFT' ? 'TURN LEFT <<<' : null;
  const topLabel = !laserDone
    ? 'SCANNING FACIAL TOPOLOGY...'
    : locked
    ? 'LOCKED ✓'
    : arrowText || 'TOPOLOGY LOCKED';

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Corner Targeting HUD scaled dynamically to faceBox */}
      <View
        style={[
          styles.faceBox,
          { left: mesh.bx1, top: mesh.by1, width: mesh.bw, height: mesh.bh },
        ]}
      >
        <View style={[styles.corner, styles.cornerTL, { borderColor: rayColor }]} />
        <View style={[styles.corner, styles.cornerTR, { borderColor: rayColor }]} />
        <View style={[styles.corner, styles.cornerBL, { borderColor: rayColor }]} />
        <View style={[styles.corner, styles.cornerBR, { borderColor: rayColor }]} />

        {/* Phase A: Glowing Cyan Horizontal Laser Scanline + Soft Gradient Trail */}
        {!laserDone && (
          <Animated.View
            style={[
              styles.laserWrap,
              { transform: [{ translateY: laserTranslateY }] },
            ]}
          >
            <View style={styles.laserTrailFar} />
            <View style={styles.laserTrailNear} />
            <View style={styles.laserBeamCore} />
          </Animated.View>
        )}
      </View>

      {/* Phase B/C: Dynamic Triangulation Edges connecting ignited nodes in real time */}
      {TRIANGULATION_EDGES.map(([a, b], idx) => {
        if (a >= ignitedCount || b >= ignitedCount) return null;
        return (
          <RayEdge
            key={`edge-${idx}`}
            p1={mesh.nodes[a]}
            p2={mesh.nodes[b]}
            color={rayColor}
            thickness={idx < 10 ? 1.5 : 1.1}
            opacity={idx < 10 ? 0.85 : 0.62}
            dashed={idx >= 24}
          />
        );
      })}

      {/* Phase B/C: 14 Sequential Igniting Landmarks with Pulsing Neon Rings */}
      {mesh.nodes.map((pt, idx) => {
        if (idx >= ignitedCount) return null;
        const isPrimary = NOSE_EYE_INDICES.has(idx);
        const dotSize = isPrimary ? 7 : 5.5;
        const nodeColor = isPrimary && !mismatch ? (locked ? '#10b981' : '#f59e0b') : rayColor;
        const isLatest = idx === ignitedCount - 1 && ignitedCount < 14;

        return (
          <React.Fragment key={pt.key}>
            <Animated.View
              style={[
                styles.nodePulseRing,
                {
                  left: pt.x - 7,
                  top: pt.y - 7,
                  borderColor: nodeColor,
                  opacity: isLatest ? 0.95 : pulseOpacity,
                  transform: [{ scale: isLatest ? 1.5 : pulseScale }],
                },
              ]}
            />
            <View
              style={[
                styles.nodeDot,
                {
                  left: pt.x - dotSize / 2,
                  top: pt.y - dotSize / 2,
                  width: dotSize,
                  height: dotSize,
                  borderRadius: dotSize / 2,
                  backgroundColor: nodeColor,
                },
              ]}
            />
          </React.Fragment>
        );
      })}

      {/* Topology Scan / Directional Turn Tag */}
      <View
        style={[
          styles.arrowPill,
          {
            left: Math.max(8, mesh.bx1 + mesh.bw / 2 - 86),
            top: Math.max(32, mesh.by1 - 22),
            borderColor: rayColor,
            backgroundColor: locked ? 'rgba(16, 185, 129, 0.2)' : 'rgba(19, 22, 28, 0.88)',
          },
        ]}
      >
        <Text numberOfLines={1} style={[styles.arrowText, { color: rayColor }]}>
          {topLabel}
        </Text>
      </View>
    </View>
  );
}

export default React.memo(FaceRayTraceOverlay);

const styles = StyleSheet.create({
  faceBox: {
    position: 'absolute',
    overflow: 'hidden',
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
  laserWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: -16,
    height: 18,
    justifyContent: 'flex-end',
  },
  laserTrailFar: {
    height: 8,
    backgroundColor: 'rgba(34, 211, 238, 0.14)',
  },
  laserTrailNear: {
    height: 6,
    backgroundColor: 'rgba(34, 211, 238, 0.38)',
  },
  laserBeamCore: {
    height: 2.5,
    backgroundColor: '#22d3ee',
    shadowColor: '#22d3ee',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 6,
  },
  ray: {
    position: 'absolute',
  },
  nodePulseRing: {
    position: 'absolute',
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.2,
  },
  nodeDot: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: '#0B1114',
  },
  arrowPill: {
    position: 'absolute',
    width: 172,
    borderWidth: 1.5,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: 'center',
  },
  arrowText: {
    fontSize: 8.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.6,
  },
});
