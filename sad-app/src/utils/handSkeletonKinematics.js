/**
 * Exponential Moving Average (EMA) Hand Kinematics & Dynamic 5-Finger Articulation.
 * - Palm center EMA alpha = 0.42
 * - Index fingertip EMA alpha = 0.58
 * - Upper-center face zone exclusion: x: 0.30..0.70, y: 0.10..0.52
 */

export const PALM_EMA_ALPHA = 0.42;
export const INDEX_TIP_EMA_ALPHA = 0.58;
export const UPPER_FACE_ZONE = {
  xMin: 0.30,
  xMax: 0.70,
  yMin: 0.10,
  yMax: 0.52,
};

const PALM_INDEX_SET = new Set([0, 1, 2, 5, 9, 13, 17]);

export function clamp01(v) {
  return Math.max(0.02, Math.min(0.98, v));
}

export function isInsideUpperFaceZone(x, y) {
  return (
    x >= UPPER_FACE_ZONE.xMin &&
    x <= UPPER_FACE_ZONE.xMax &&
    y >= UPPER_FACE_ZONE.yMin &&
    y <= UPPER_FACE_ZONE.yMax
  );
}

/**
 * Applies dual-alpha EMA smoothing across all 21 hand landmarks.
 */
export function smoothHandLandmarksEMA(rawLandmarks, prevSmoothed) {
  if (!Array.isArray(rawLandmarks) || rawLandmarks.length < 21) return null;
  if (!Array.isArray(prevSmoothed) || prevSmoothed.length < 21) {
    return rawLandmarks.map((pt) => [clamp01(pt[0]), clamp01(pt[1])]);
  }

  return rawLandmarks.map((pt, idx) => {
    const a = PALM_INDEX_SET.has(idx) ? PALM_EMA_ALPHA : INDEX_TIP_EMA_ALPHA;
    const sx = prevSmoothed[idx][0] * (1 - a) + pt[0] * a;
    const sy = prevSmoothed[idx][1] * (1 - a) + pt[1] * a;
    return [clamp01(sx), clamp01(sy)];
  });
}

/**
 * Generates dynamically articulated 21-point normalized landmarks [[x, y], ...]
 * driven by hand centroid (palmX, palmY), velocity (vx, vy), tilt, and pinch proximity.
 */
export function articulateHand21({
  palmX = 0.5,
  palmY = 0.58,
  vx = 0,
  vy = 0,
  tilt = 0,
  pinchRatio = 0, // 0 = open, 1 = pinched
  side = 'Right',
  span = 0.26,
} = {}) {
  const dir = side === 'Left' ? -1 : 1;
  const speed = Math.min(1, Math.hypot(vx, vy) * 8);
  const clampedTilt = Math.max(-0.45, Math.min(0.45, tilt + vx * 1.4));
  const cosT = Math.cos(clampedTilt);
  const sinT = Math.sin(clampedTilt);

  const rotateOffset = (dx, dy) => [
    clamp01(palmX + (dx * cosT - dy * sinT) * span),
    clamp01(palmY + (dx * sinT + dy * cosT) * span),
  ];

  // Dynamic curl & velocity trail per finger
  const pinchClose = Math.max(0, Math.min(1, pinchRatio));
  const trailX = Math.max(-0.18, Math.min(0.18, -vx * 0.9));
  const trailY = Math.max(-0.18, Math.min(0.18, -vy * 0.9));
  const curl = 0.14 * speed;

  // Wrist & Palm anchors
  const wrist = rotateOffset(0, 0.72);
  const idxMcp = rotateOffset(-0.26 * dir, -0.04);
  const midMcp = rotateOffset(-0.02 * dir, -0.09);
  const ringMcp = rotateOffset(0.22 * dir, -0.02);
  const pinkyMcp = rotateOffset(0.44 * dir, 0.10);

  // Thumb articulates inward toward Index tip as pinchRatio approaches 1
  const tSpread = 1 - pinchClose * 0.55;
  const thumb1 = rotateOffset(-0.34 * dir, 0.44);
  const thumb2 = rotateOffset((-0.56 * tSpread - 0.12 * pinchClose) * dir, 0.16);
  const thumb3 = rotateOffset((-0.68 * tSpread - 0.18 * pinchClose) * dir, -0.14 - 0.18 * pinchClose);
  const thumb4 = rotateOffset(
    (-0.62 * tSpread - 0.24 * pinchClose) * dir + trailX * 0.4,
    -0.44 - 0.28 * pinchClose + trailY * 0.4
  );

  // Index finger trajectory beam (nodes 5 -> 6 -> 7 -> 8) extends cleanly and meets thumb on pinch
  const idxDipPull = pinchClose * 0.18;
  const idx6 = rotateOffset(-0.27 * dir + trailX * 0.3, -0.38);
  const idx7 = rotateOffset(-0.27 * dir + trailX * 0.65, -0.68 + idxDipPull);
  const idx8 = rotateOffset(
    (-0.26 - 0.02 * pinchClose) * dir + trailX,
    -0.96 + pinchClose * 0.24 + trailY
  );

  // Middle, Ring, Pinky dynamically relax/curl with hand velocity & pinch
  const midCurl = 0.22 + curl + pinchClose * 0.12;
  const ringCurl = 0.28 + curl + pinchClose * 0.14;
  const pinkyCurl = 0.32 + curl + pinchClose * 0.16;

  const mid10 = rotateOffset(-0.02 * dir + trailX * 0.2, -0.44 + midCurl * 0.25);
  const mid11 = rotateOffset(-0.01 * dir + trailX * 0.4, -0.68 + midCurl * 0.55);
  const mid12 = rotateOffset(0.01 * dir + trailX * 0.55, -0.84 + midCurl * 0.9);

  const ring14 = rotateOffset(0.24 * dir + trailX * 0.2, -0.35 + ringCurl * 0.25);
  const ring15 = rotateOffset(0.25 * dir + trailX * 0.35, -0.56 + ringCurl * 0.55);
  const ring16 = rotateOffset(0.25 * dir + trailX * 0.5, -0.70 + ringCurl * 0.9);

  const pinky18 = rotateOffset(0.47 * dir + trailX * 0.15, -0.20 + pinkyCurl * 0.25);
  const pinky19 = rotateOffset(0.49 * dir + trailX * 0.3, -0.37 + pinkyCurl * 0.55);
  const pinky20 = rotateOffset(0.49 * dir + trailX * 0.45, -0.49 + pinkyCurl * 0.9);

  return [
    wrist,
    thumb1,
    thumb2,
    thumb3,
    thumb4,
    idxMcp,
    idx6,
    idx7,
    idx8,
    midMcp,
    mid10,
    mid11,
    mid12,
    ringMcp,
    ring14,
    ring15,
    ring16,
    pinkyMcp,
    pinky18,
    pinky19,
    pinky20,
  ];
}
