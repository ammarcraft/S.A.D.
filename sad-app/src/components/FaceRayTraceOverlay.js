import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

function RaySegment({ p1, p2, color, thickness = 1.4, opacity = 0.8, dashed = false }) {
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
 * Multi-Node Facial Landmark Mesh & Ray-Tracing HUD.
 * Strictly hidden (returns null) when visible === false (empty wall / no face in ROI).
 */
function FaceRayTraceOverlay({
  width,
  height,
  visible = false,
  faceBox = null,
  direction = null, // 'RIGHT' | 'LEFT' | null
  locked = false,
  mismatch = false,
}) {
  const mesh = useMemo(() => {
    if (!visible || !width || !height) return null;
    const fb = faceBox || { x1: 0.28, y1: 0.14, x2: 0.72, y2: 0.84 };
    const bx1 = Math.max(12, fb.x1 * width);
    const by1 = Math.max(12, fb.y1 * height);
    const bx2 = Math.min(width - 12, fb.x2 * width);
    const by2 = Math.min(height - 12, fb.y2 * height);
    const bw = Math.max(60, bx2 - bx1);
    const bh = Math.max(72, by2 - by1);

    const biasX = direction === 'RIGHT' ? 0.045 : direction === 'LEFT' ? -0.045 : 0;
    const cx = bx1 + bw * (0.5 + biasX);

    const nodes = {
      forehead: { x: cx, y: by1 + bh * 0.14 },
      leftEye: { x: bx1 + bw * (0.31 + biasX * 0.6), y: by1 + bh * 0.36 },
      rightEye: { x: bx1 + bw * (0.69 + biasX * 0.6), y: by1 + bh * 0.36 },
      noseBridge: { x: cx, y: by1 + bh * 0.38 },
      noseTip: { x: cx + bw * biasX * 0.35, y: by1 + bh * 0.54 },
      leftCheek: { x: bx1 + bw * 0.21, y: by1 + bh * 0.56 },
      rightCheek: { x: bx1 + bw * 0.79, y: by1 + bh * 0.56 },
      mouthLeft: { x: bx1 + bw * (0.37 + biasX * 0.4), y: by1 + bh * 0.72 },
      mouthRight: { x: bx1 + bw * (0.63 + biasX * 0.4), y: by1 + bh * 0.72 },
      chin: { x: bx1 + bw * 0.5, y: by1 + bh * 0.89 },
    };

    const rays = [
      // Forehead-to-chin vertical axis ray
      [nodes.forehead, nodes.noseBridge],
      [nodes.noseBridge, nodes.noseTip],
      [nodes.noseTip, nodes.chin],
      // Eye-line & brow triangulation rays
      [nodes.leftEye, nodes.rightEye],
      [nodes.forehead, nodes.leftEye],
      [nodes.forehead, nodes.rightEye],
      // Cheekbone triangulation rays
      [nodes.leftEye, nodes.leftCheek],
      [nodes.rightEye, nodes.rightCheek],
      [nodes.leftCheek, nodes.noseBridge],
      [nodes.rightCheek, nodes.noseBridge],
      [nodes.leftCheek, nodes.noseTip],
      [nodes.rightCheek, nodes.noseTip],
      [nodes.leftCheek, nodes.chin],
      [nodes.rightCheek, nodes.chin],
      // Mouth / jawline convergence rays
      [nodes.noseTip, nodes.mouthLeft],
      [nodes.noseTip, nodes.mouthRight],
      [nodes.mouthLeft, nodes.chin],
      [nodes.mouthRight, nodes.chin],
    ];

    return { bx1, by1, bw, bh, nodes, rays };
  }, [visible, width, height, faceBox, direction]);

  if (!visible || !mesh) {
    return null;
  }

  const rayColor = mismatch ? '#E57373' : locked ? '#10B981' : '#2dd4bf';
  const arrowText =
    direction === 'RIGHT' ? '>>> TURN RIGHT' : direction === 'LEFT' ? 'TURN LEFT <<<' : null;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Cyan / Emerald / Red Corner Targeting Brackets */}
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
      </View>

      {/* Triangulation & Axis Rays */}
      {mesh.rays.map(([p1, p2], idx) => (
        <RaySegment
          key={`ray-${idx}`}
          p1={p1}
          p2={p2}
          color={rayColor}
          thickness={idx < 4 ? 1.7 : 1.1}
          opacity={idx < 4 ? 0.9 : 0.65}
          dashed={idx >= 12}
        />
      ))}

      {/* Nose-Bridge & Facial Landmark Nodes */}
      {Object.entries(mesh.nodes).map(([key, pt]) => {
        const isNose = key === 'noseBridge' || key === 'noseTip';
        const isEye = key === 'leftEye' || key === 'rightEye';
        const size = isNose || isEye ? 7 : 5;
        return (
          <View
            key={key}
            style={[
              styles.node,
              {
                left: pt.x - size / 2,
                top: pt.y - size / 2,
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: isNose && !mismatch ? (locked ? '#10B981' : '#f59e0b') : rayColor,
              },
            ]}
          />
        );
      })}

      {/* Dynamic Directional Arrow Badge (>>> Right / <<< Left) turning emerald on lock */}
      {arrowText && (
        <View
          style={[
            styles.arrowPill,
            {
              left: Math.max(8, mesh.bx1 + mesh.bw / 2 - 58),
              top: Math.max(36, mesh.by1 - 24),
              borderColor: rayColor,
              backgroundColor: locked ? 'rgba(16, 185, 129, 0.2)' : 'rgba(19, 22, 28, 0.88)',
            },
          ]}
        >
          <Text style={[styles.arrowText, { color: rayColor }]}>
            {locked ? 'LOCKED ✓' : arrowText}
          </Text>
        </View>
      )}
    </View>
  );
}

export default React.memo(FaceRayTraceOverlay);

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
  ray: {
    position: 'absolute',
  },
  node: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: '#0B1114',
  },
  arrowPill: {
    position: 'absolute',
    width: 116,
    borderWidth: 1.5,
    borderRadius: 5,
    paddingVertical: 2,
    alignItems: 'center',
  },
  arrowText: {
    fontSize: 9.5,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.7,
  },
});
