import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Line, Path } from 'react-native-svg';

/**
 * 32-Vertex Anatomical 3D Facial Topology (normalized head space: x,y in [-1..1], z depth out [+]):
 *  0..8   : 9-point smooth Jawline & Chin V-contour (L Temple -> L Jaw -> Chin -> R Jaw -> R Temple)
 *  9..15  : Forehead Crown (9) + Left Brow Arch (10,11,12) + Right Brow Arch (13,14,15)
 * 16..23  : Almond Ocular Contours & Concentric Pupil Anchors (17: L Pupil, 21: R Pupil)
 * 24..31  : Nasal Spine (24), Nose Tip Apex (25), Nostril Wings (26,27), Cheekbones (28,29), Philtrum (30), Sub-Chin (31)
 */
const ANATOMICAL_VERTICES_3D = [
  // 0..8: Jawline & Chin V-Contour (9 vertices)
  { key: 'lTemple', x: -0.78, y: -0.40, z: -0.24 },    // 0
  { key: 'lHinge', x: -0.75, y: -0.02, z: -0.18 },     // 1
  { key: 'lJawAng', x: -0.63, y: 0.38, z: -0.11 },     // 2
  { key: 'lJawLow', x: -0.35, y: 0.72, z: 0.06 },      // 3
  { key: 'chinApex', x: 0.0, y: 0.91, z: 0.18 },       // 4
  { key: 'rJawLow', x: 0.35, y: 0.72, z: 0.06 },       // 5
  { key: 'rJawAng', x: 0.63, y: 0.38, z: -0.11 },      // 6
  { key: 'rHinge', x: 0.75, y: -0.02, z: -0.18 },      // 7
  { key: 'rTemple', x: 0.78, y: -0.40, z: -0.24 },     // 8

  // 9..15: Cranial Crown + Curved Brow Arches (7 vertices)
  { key: 'crown', x: 0.0, y: -0.78, z: 0.12 },        // 9
  { key: 'lBrowOut', x: -0.58, y: -0.32, z: 0.04 },    // 10
  { key: 'lBrowPeak', x: -0.35, y: -0.40, z: 0.14 },   // 11
  { key: 'lBrowIn', x: -0.13, y: -0.32, z: 0.21 },     // 12
  { key: 'rBrowIn', x: 0.13, y: -0.32, z: 0.21 },      // 13
  { key: 'rBrowPeak', x: 0.35, y: -0.40, z: 0.14 },    // 14
  { key: 'rBrowOut', x: 0.58, y: -0.32, z: 0.04 },     // 15

  // 16..23: Almond Eye Sockets & Pupils (8 vertices)
  { key: 'lEyeOut', x: -0.53, y: -0.16, z: 0.05 },     // 16
  { key: 'lPupil', x: -0.34, y: -0.16, z: 0.14 },      // 17
  { key: 'lEyeIn', x: -0.16, y: -0.15, z: 0.20 },      // 18
  { key: 'lOrbitLow', x: -0.34, y: -0.05, z: 0.15 },   // 19
  { key: 'rEyeIn', x: 0.16, y: -0.15, z: 0.20 },       // 20
  { key: 'rPupil', x: 0.34, y: -0.16, z: 0.14 },       // 21
  { key: 'rEyeOut', x: 0.53, y: -0.16, z: 0.05 },      // 22
  { key: 'rOrbitLow', x: 0.34, y: -0.05, z: 0.15 },    // 23

  // 24..31: Nasal Spine, Nostril Wings, Cheekbones & Lower Axis (8 vertices)
  { key: 'noseBridge', x: 0.0, y: -0.16, z: 0.29 },    // 24
  { key: 'noseTip', x: 0.0, y: 0.17, z: 0.44 },        // 25
  { key: 'lNostril', x: -0.15, y: 0.21, z: 0.27 },     // 26
  { key: 'rNostril', x: 0.15, y: 0.21, z: 0.27 },      // 27
  { key: 'lCheek', x: -0.48, y: 0.15, z: 0.14 },       // 28
  { key: 'rCheek', x: 0.48, y: 0.15, z: 0.14 },        // 29
  { key: 'philtrum', x: 0.0, y: 0.41, z: 0.27 },       // 30
  { key: 'subChin', x: 0.0, y: 0.65, z: 0.22 },        // 31
];

// Fine low-opacity (0.35) 3D cheekbone-to-jaw & cranial depth triangulation mesh
const DEPTH_TRIANGULATION_EDGES = [
  // Cranial top struts
  [9, 0], [9, 10], [9, 11], [9, 12], [9, 13], [9, 14], [9, 15], [9, 8],
  // Temple -> Brow -> Outer eye
  [0, 10], [0, 16], [10, 16], [11, 17], [12, 18], [12, 24],
  [8, 15], [8, 22], [15, 22], [14, 21], [13, 20], [13, 24],
  // Cheekbone & orbital-to-nasal triangulation
  [1, 16], [1, 28], [16, 28], [19, 28], [18, 26], [19, 26], [28, 26], [28, 25],
  [7, 22], [7, 29], [22, 29], [23, 29], [20, 27], [23, 27], [29, 27], [29, 25],
  // Cheekbone-to-jaw & chin convergence
  [1, 2], [28, 2], [28, 3], [26, 30], [26, 3], [28, 30],
  [7, 6], [29, 6], [29, 5], [27, 30], [27, 5], [29, 30],
  [3, 31], [5, 31], [3, 4], [5, 4], [25, 30], [30, 31], [31, 4],
];

// Structural primary contours (nasal spine, brow bridge, eye bridge)
const PRIMARY_STRUCTURAL_EDGES = [
  [9, 24], [24, 25], [25, 26], [25, 27], [26, 27],
  [12, 13], [18, 24], [20, 24],
];

/**
 * Project 32 normalized facial vertices through live 3D yaw rotation matrix:
 * - cos(yaw) horizontal foreshortening
 * - z * sin(yaw) depth parallax so nose tip & cheekbones wrap smoothly with head turns
 */
function projectVertices3D(faceBox, yawRad, width, height) {
  const fb = faceBox || { x1: 0.27, y1: 0.14, x2: 0.73, y2: 0.85 };
  const bx1 = Math.max(8, fb.x1 * width);
  const by1 = Math.max(8, fb.y1 * height);
  const bx2 = Math.min(width - 8, fb.x2 * width);
  const by2 = Math.min(height - 8, fb.y2 * height);
  const bw = Math.max(72, bx2 - bx1);
  const bh = Math.max(84, by2 - by1);
  const fCx = typeof fb.cx === 'number' ? fb.cx * width : bx1 + bw * 0.5;
  const fCy = typeof fb.cy === 'number' ? fb.cy * height : by1 + bh * 0.5;

  const theta = Math.max(-0.58, Math.min(0.58, Number(yawRad) || 0));
  const cosY = Math.cos(theta);
  const sinY = Math.sin(theta);

  const projected = ANATOMICAL_VERTICES_3D.map((v) => {
    const xRot = v.x * cosY + v.z * sinY;
    const zRot = -v.x * sinY + v.z * cosY;
    const persp = 1 / (1 - zRot * 0.22);
    return {
      key: v.key,
      x: fCx + xRot * persp * (bw * 0.48),
      y: fCy + v.y * persp * (bh * 0.48),
      z: zRot,
    };
  });

  return { bx1, by1, bx2, by2, bw, bh, fCx, fCy, theta, projected };
}

function buildPolylinePath(pts) {
  if (!pts || pts.length === 0) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
}

function buildAlmondEyePath(outer, inner, pupil, lowRim) {
  const upperY = pupil.y - Math.max(5, Math.abs(lowRim.y - pupil.y) * 0.92);
  const midX = (outer.x + inner.x) * 0.5;
  const lowY = lowRim.y + 1.5;
  return [
    `M ${outer.x.toFixed(1)} ${outer.y.toFixed(1)}`,
    `Q ${midX.toFixed(1)} ${upperY.toFixed(1)} ${inner.x.toFixed(1)} ${inner.y.toFixed(1)}`,
    `Q ${midX.toFixed(1)} ${lowY.toFixed(1)} ${outer.x.toFixed(1)} ${outer.y.toFixed(1)}`,
    'Z',
  ].join(' ');
}

/**
 * Iron Man / J.A.R.V.I.S.-Grade 32-Vertex 3D Anatomical Facial Topology HUD:
 * - Hairline 1px neon cyan (#22d3ee / #38bdf8) triangulation + 2.5px glowing laser micro-vertices
 * - 9-point jawline & chin V-contour, curved brow polylines, almond eye contours & concentric pupil reticles
 * - Nasal spine axis, nostril wing triangle, and low-opacity (0.35) cheekbone-to-jaw 3D mesh
 * - Segmented J.A.R.V.I.S. concentric orbital HUD + smooth horizontal cyan laser scanline
 * - Strictly rendered inside BiometricGateway.js ONLY.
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
  const orbitSpin = useRef(new Animated.Value(0)).current;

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

    const sweepAnim = Animated.timing(laserProg, {
      toValue: 1,
      duration: 420,
      easing: Easing.inOut(Easing.quad),
      useNativeDriver: true,
    });
    sweepAnim.start(() => {
      setLaserDone(true);
    });

    // Sequential ignition across all 32 vertices (2 per 25ms tick -> complete in ~400ms)
    let count = 0;
    const nodeTimer = setInterval(() => {
      count += 2;
      setIgnitedCount(Math.min(32, count));
      if (count >= 32) {
        clearInterval(nodeTimer);
      }
    }, 26);

    orbitSpin.setValue(0);
    const orbitLoop = Animated.loop(
      Animated.timing(orbitSpin, {
        toValue: 1,
        duration: 9000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    orbitLoop.start();

    return () => {
      clearInterval(nodeTimer);
      sweepAnim.stop();
      orbitLoop.stop();
    };
  }, [visible, scanKey, laserProg, orbitSpin]);

  const mesh = useMemo(() => {
    if (!visible || !width || !height) return null;
    const proj = projectVertices3D(faceBox, yawOffset, width, height);
    const pts = proj.projected;

    const jawPath = buildPolylinePath(pts.slice(0, 9));
    const leftBrowPath = buildPolylinePath([pts[10], pts[11], pts[12]]);
    const rightBrowPath = buildPolylinePath([pts[13], pts[14], pts[15]]);
    const leftEyePath = buildAlmondEyePath(pts[16], pts[18], pts[17], pts[19]);
    const rightEyePath = buildAlmondEyePath(pts[22], pts[20], pts[21], pts[23]);

    const yawDeg = Math.round((proj.theta * 180) / Math.PI);
    const orbitR = Math.max(46, Math.min(width, height) * 0.41);

    return {
      ...proj,
      jawPath,
      leftBrowPath,
      rightBrowPath,
      leftEyePath,
      rightEyePath,
      yawDeg,
      orbitR,
    };
  }, [visible, width, height, faceBox, yawOffset]);

  if (!visible || !mesh) {
    return null;
  }

  const primaryColor = mismatch ? '#ef4444' : locked ? '#10b981' : '#22d3ee';
  const secondaryColor = mismatch ? '#f87171' : locked ? '#34d399' : '#38bdf8';

  const laserTranslateY = laserProg.interpolate({
    inputRange: [0, 1],
    outputRange: [0, mesh.bh],
  });
  const orbitDegCw = orbitSpin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });
  const orbitDegCcw = orbitSpin.interpolate({
    inputRange: [0, 1],
    outputRange: ['360deg', '0deg'],
  });

  const yawStr = `${mesh.yawDeg >= 0 ? '+' : ''}${mesh.yawDeg}°`;
  const arrowText =
    direction === 'RIGHT' ? '>>> TURN RIGHT' : direction === 'LEFT' ? 'TURN LEFT <<<' : 'J.A.R.V.I.S. 3D';
  const hudReadout = mismatch
    ? `MISMATCH // YAW ${yawStr}`
    : locked
    ? `DEPTH LOCK ✓ // YAW ${yawStr}`
    : !laserDone
    ? `SCANNING 32-VTX // YAW ${yawStr}`
    : `${arrowText} // YAW ${yawStr}`;

  const orbSize = mesh.orbitR * 2 + 18;
  const orbCenter = orbSize / 2;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {/* Segmented Rotating J.A.R.V.I.S. Concentric Orbital HUD centered on tracked face */}
      <Animated.View
        style={[
          styles.orbitLayer,
          {
            left: mesh.fCx - orbCenter,
            top: mesh.fCy - orbCenter,
            width: orbSize,
            height: orbSize,
            transform: [{ rotate: orbitDegCw }],
          },
        ]}
      >
        <Svg width={orbSize} height={orbSize}>
          <Circle
            cx={orbCenter}
            cy={orbCenter}
            r={mesh.orbitR}
            stroke={secondaryColor}
            strokeWidth={1.1}
            strokeOpacity={0.48}
            strokeDasharray="24 14 8 14"
            fill="none"
          />
          <Circle
            cx={orbCenter}
            cy={orbCenter}
            r={mesh.orbitR + 6}
            stroke={primaryColor}
            strokeWidth={0.8}
            strokeOpacity={0.28}
            strokeDasharray="4 10"
            fill="none"
          />
        </Svg>
      </Animated.View>

      <Animated.View
        style={[
          styles.orbitLayer,
          {
            left: mesh.fCx - orbCenter,
            top: mesh.fCy - orbCenter,
            width: orbSize,
            height: orbSize,
            transform: [{ rotate: orbitDegCcw }],
          },
        ]}
      >
        <Svg width={orbSize} height={orbSize}>
          <Circle
            cx={orbCenter}
            cy={orbCenter}
            r={mesh.orbitR - 9}
            stroke={primaryColor}
            strokeWidth={0.9}
            strokeOpacity={0.35}
            strokeDasharray="16 26"
            fill="none"
          />
        </Svg>
      </Animated.View>

      {/* Precision Hairline 32-Vertex 3D Anatomical Topology SVG */}
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        {/* Fine low-opacity (0.35) cheekbone-to-jaw & cranial depth triangulation mesh */}
        <G stroke={secondaryColor} strokeWidth={0.85} strokeOpacity={0.35}>
          {DEPTH_TRIANGULATION_EDGES.map(([a, b], idx) => {
            if (a >= ignitedCount || b >= ignitedCount) return null;
            const p1 = mesh.projected[a];
            const p2 = mesh.projected[b];
            return (
              <Line
                key={`tri-${idx}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
              />
            );
          })}
        </G>

        {/* Primary Nasal Spine + Nostril Wing Triangle + Eye Bridge */}
        <G stroke={primaryColor} strokeWidth={1.05} strokeOpacity={0.82}>
          {PRIMARY_STRUCTURAL_EDGES.map(([a, b], idx) => {
            if (a >= ignitedCount || b >= ignitedCount) return null;
            const p1 = mesh.projected[a];
            const p2 = mesh.projected[b];
            return (
              <Line
                key={`pri-${idx}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
              />
            );
          })}
        </G>

        {/* 9-Point Smooth Jawline & Chin V-Contour */}
        {ignitedCount >= 9 && (
          <Path
            d={mesh.jawPath}
            stroke={primaryColor}
            strokeWidth={1.15}
            strokeOpacity={0.88}
            fill="none"
          />
        )}

        {/* Curved Brow Arches */}
        {ignitedCount >= 16 && (
          <G stroke={secondaryColor} strokeWidth={1.1} strokeOpacity={0.86} fill="none">
            <Path d={mesh.leftBrowPath} />
            <Path d={mesh.rightBrowPath} />
          </G>
        )}

        {/* Almond Eye Contours & Concentric Pupil Micro-Reticles */}
        {ignitedCount >= 24 && (
          <G>
            <Path
              d={mesh.leftEyePath}
              stroke={primaryColor}
              strokeWidth={1.0}
              strokeOpacity={0.82}
              fill="none"
            />
            <Path
              d={mesh.rightEyePath}
              stroke={primaryColor}
              strokeWidth={1.0}
              strokeOpacity={0.82}
              fill="none"
            />
            {[mesh.projected[17], mesh.projected[21]].map((eye, idx) => (
              <G key={`pupil-${idx}`}>
                <Circle
                  cx={eye.x}
                  cy={eye.y}
                  r={7.5}
                  stroke={secondaryColor}
                  strokeWidth={0.85}
                  strokeOpacity={0.78}
                  strokeDasharray="3 2.5"
                  fill="none"
                />
                <Circle
                  cx={eye.x}
                  cy={eye.y}
                  r={3.2}
                  stroke={primaryColor}
                  strokeWidth={0.95}
                  strokeOpacity={0.95}
                  fill="none"
                />
              </G>
            ))}
          </G>
        )}

        {/* 2.5px Glowing Laser Micro-Vertices across all 32 anatomical points */}
        {mesh.projected.map((pt, idx) => {
          if (idx >= ignitedCount) return null;
          const isAnchor = idx === 4 || idx === 17 || idx === 21 || idx === 25;
          const dotR = isAnchor ? 1.65 : 1.25; // ~2.5px diameter micro-vertex
          return (
            <G key={pt.key}>
              <Circle
                cx={pt.x}
                cy={pt.y}
                r={dotR + 1.8}
                fill={primaryColor}
                fillOpacity={0.22}
              />
              <Circle
                cx={pt.x}
                cy={pt.y}
                r={dotR}
                fill={isAnchor ? '#E6FBFF' : primaryColor}
                fillOpacity={0.96}
              />
            </G>
          );
        })}
      </Svg>

      {/* Precision Micro-Brackets + Phase-A Horizontal Cyan Laser Scanline */}
      <View
        style={[
          styles.faceBox,
          { left: mesh.bx1, top: mesh.by1, width: mesh.bw, height: mesh.bh },
        ]}
      >
        <View style={[styles.corner, styles.cornerTL, { borderColor: primaryColor }]} />
        <View style={[styles.corner, styles.cornerTR, { borderColor: primaryColor }]} />
        <View style={[styles.corner, styles.cornerBL, { borderColor: primaryColor }]} />
        <View style={[styles.corner, styles.cornerBR, { borderColor: primaryColor }]} />

        {!laserDone && (
          <Animated.View
            style={[
              styles.laserWrap,
              { transform: [{ translateY: laserTranslateY }] },
            ]}
          >
            <View style={[styles.laserTrailFar, { backgroundColor: `${primaryColor}22` }]} />
            <View style={[styles.laserTrailNear, { backgroundColor: `${primaryColor}60` }]} />
            <View style={[styles.laserBeamCore, { backgroundColor: primaryColor, shadowColor: primaryColor }]} />
          </Animated.View>
        )}
      </View>

      {/* Compact J.A.R.V.I.S. Telemetry Readout (YAW / DEPTH LOCK) */}
      <View
        style={[
          styles.hudPill,
          {
            left: Math.max(8, Math.min(width - 200, mesh.fCx - 96)),
            top: Math.max(30, mesh.by1 - 21),
            borderColor: primaryColor,
            backgroundColor: locked ? 'rgba(16, 185, 129, 0.22)' : 'rgba(11, 16, 24, 0.86)',
          },
        ]}
      >
        <Text numberOfLines={1} style={[styles.hudText, { color: primaryColor }]}>
          {hudReadout}
        </Text>
      </View>
    </View>
  );
}

export default React.memo(FaceRayTraceOverlay);

const styles = StyleSheet.create({
  orbitLayer: {
    position: 'absolute',
  },
  faceBox: {
    position: 'absolute',
    overflow: 'hidden',
  },
  corner: {
    position: 'absolute',
    width: 14,
    height: 14,
  },
  cornerTL: { top: 0, left: 0, borderTopWidth: 1.8, borderLeftWidth: 1.8 },
  cornerTR: { top: 0, right: 0, borderTopWidth: 1.8, borderRightWidth: 1.8 },
  cornerBL: { bottom: 0, left: 0, borderBottomWidth: 1.8, borderLeftWidth: 1.8 },
  cornerBR: { bottom: 0, right: 0, borderBottomWidth: 1.8, borderRightWidth: 1.8 },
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
  },
  laserTrailNear: {
    height: 6,
  },
  laserBeamCore: {
    height: 2,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 6,
  },
  hudPill: {
    position: 'absolute',
    width: 192,
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    alignItems: 'center',
  },
  hudText: {
    fontSize: 8,
    fontFamily: 'monospace',
    fontWeight: '900',
    letterSpacing: 0.5,
  },
});
