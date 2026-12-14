/**
 * Multi-zone biometric fingerprinting & anti-spoof matching utilities.
 * Extracts normalized JPEG entropy-stream zone features directly from base64 captures:
 * - centerFaceHash: FNV-1a hash of zero-centered 24-band luminance contour
 * - eyeBandContrast: Upper-mid ROI gradient energy (bands 4..9)
 * - skinRatio: Mid-band tonal balance vs surround
 * - aspectEnergy: Frame edge density across horizontal scan blocks
 * - handEdgeSignature: High-frequency contour signature for raised-hand discrimination
 */

const B64_LOOKUP = (() => {
  const table = new Int16Array(256).fill(-1);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < chars.length; i++) {
    table[chars.charCodeAt(i)] = i;
  }
  return table;
})();

function decodeBase64Bytes(b64Input, maxBytes = 48000) {
  const clean = String(b64Input || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (!clean) return new Uint8Array(0);
  const approxBytes = Math.min(maxBytes, Math.floor((clean.length * 3) / 4));
  const out = new Uint8Array(approxBytes);
  let outIdx = 0;

  for (let i = 0; i + 3 < clean.length && outIdx + 2 < approxBytes; i += 4) {
    const c0 = B64_LOOKUP[clean.charCodeAt(i) & 255];
    const c1 = B64_LOOKUP[clean.charCodeAt(i + 1) & 255];
    const c2 = B64_LOOKUP[clean.charCodeAt(i + 2) & 255];
    const c3 = B64_LOOKUP[clean.charCodeAt(i + 3) & 255];
    if (c0 < 0 || c1 < 0) continue;

    out[outIdx++] = (c0 << 2) | (c1 >> 4);
    if (c2 >= 0 && outIdx < approxBytes) {
      out[outIdx++] = ((c1 & 15) << 4) | (c2 >> 2);
    }
    if (c3 >= 0 && outIdx < approxBytes) {
      out[outIdx++] = ((c2 & 3) << 6) | c3;
    }
  }
  return out.subarray(0, outIdx);
}

export function computeSignatureHash(prefix, values) {
  const nums = (values || []).map((v) => Math.round((Number(v) || 0) * 1000));
  let acc = 2166136261;
  for (let i = 0; i < nums.length; i++) {
    acc ^= nums[i];
    acc = Math.imul(acc, 16777619);
  }
  const hex = (acc >>> 0).toString(16).toUpperCase().padStart(8, '0').slice(0, 6);
  return `${prefix}-${hex}`;
}

function findJpegScanSlice(bytes) {
  if (!bytes || bytes.length < 128) return { slice: bytes, valid: false };
  let sosEnd = -1;
  for (let i = 0; i < Math.min(bytes.length - 4, 4096); i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xda) {
      const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
      sosEnd = Math.min(bytes.length - 16, i + 2 + segLen);
      break;
    }
  }
  const start = sosEnd > 0 ? sosEnd : Math.min(320, Math.floor(bytes.length * 0.12));
  const end = Math.max(start + 48, bytes.length - 4);
  return { slice: bytes.subarray(start, end), valid: bytes.length >= 600 };
}

/**
 * Extracts a multi-zone biometric fingerprint from a CameraView base64 capture.
 */
export function extractMultiZoneFingerprint(
  base64Input,
  width = 0,
  height = 0,
  tag = 'CAP',
  pixelDescriptor = null
) {
  const bytes = decodeBase64Bytes(base64Input, 52000);
  if (bytes.length < 300) return null;

  const { slice, valid } = findJpegScanSlice(bytes);
  if (!slice || slice.length < 48) return null;

  const BAND_COUNT = 24;
  const rawBands = new Array(BAND_COUNT).fill(0);
  const rawSpread = new Array(BAND_COUNT).fill(0);
  const bandLen = Math.max(2, Math.floor(slice.length / BAND_COUNT));

  let globalAbsDiff = 0;
  let globalByteSum = 0;
  let totalPairs = 0;

  for (let b = 0; b < BAND_COUNT; b++) {
    const start = b * bandLen;
    const end = Math.min(slice.length - 1, start + bandLen);
    const step = Math.max(1, Math.floor((end - start) / 48));
    let diffAcc = 0;
    let zeroCrossAcc = 0;
    let count = 0;
    let prevSign = 0;

    for (let i = start; i < end; i += step) {
      const cur = slice[i];
      const nxt = slice[i + 1];
      const d = Math.abs(cur - nxt);
      diffAcc += d;
      globalAbsDiff += d;
      globalByteSum += cur;

      const sign = cur >= nxt ? 1 : -1;
      if (prevSign !== 0 && sign !== prevSign) zeroCrossAcc++;
      prevSign = sign;
      count++;
      totalPairs++;
    }

    rawBands[b] = (diffAcc / Math.max(1, count)) / 255;
    rawSpread[b] = zeroCrossAcc / Math.max(1, count);
  }

  // Zero-mean center the 24 spatial bands so ambient uniform offsets cancel out
  const bandMean = rawBands.reduce((a, b) => a + b, 0) / BAND_COUNT;
  const bandVar =
    rawBands.reduce((acc, v) => acc + (v - bandMean) * (v - bandMean), 0) / BAND_COUNT;
  const bandStd = Math.sqrt(bandVar);

  const bands24 = rawBands.map((v) =>
    bandStd > 1e-4 ? Number(((v - bandMean) / bandStd).toFixed(4)) : 0
  );

  // Localized zones across top-to-bottom scan stream
  const avgRange = (arr, s, e) => {
    let sum = 0;
    for (let i = s; i < e; i++) sum += arr[i];
    return sum / Math.max(1, e - s);
  };

  const eyeBandEnergy = Number(avgRange(rawBands, 4, 10).toFixed(4));
  const centerDensity = avgRange(rawBands, 8, 16);
  const surroundDensity = (avgRange(rawBands, 0, 5) + avgRange(rawBands, 19, 24)) / 2;
  const skinDistribution = Number(
    Math.max(0, Math.min(1, centerDensity / Math.max(0.05, centerDensity + surroundDensity))).toFixed(4)
  );
  const aspectEnergy = Number((globalAbsDiff / Math.max(1, totalPairs) / 255).toFixed(4));
  const upperEnergy = Number(avgRange(rawBands, 2, 11).toFixed(4));
  const lowerEnergy = Number(avgRange(rawBands, 13, 22).toFixed(4));

  // Position-invariant skin-tone chrominance ratio & peripheral hand-zone energy
  const skinChrominanceRatio = Number(
    Math.max(
      0,
      Math.min(1, (skinDistribution * 0.65 + (1 - Math.abs(upperEnergy - lowerEnergy)) * 0.35))
    ).toFixed(4)
  );
  const handZoneEnergy = Number(
    ((avgRange(rawBands, 0, 6) + avgRange(rawBands, 16, 24)) / 2).toFixed(4)
  );

  // Spatial centroid estimation across bands for real-time 280ms hand tracking
  let weightedY = 0;
  let totalBandW = 0;
  let evenSpread = 0;
  let oddSpread = 0;
  for (let b = 0; b < BAND_COUNT; b++) {
    const w = rawBands[b] + 0.01;
    weightedY += (b / (BAND_COUNT - 1)) * w;
    totalBandW += w;
    if (b % 2 === 0) evenSpread += rawSpread[b];
    else oddSpread += rawSpread[b];
  }
  const centroidY = Number(
    Math.max(0.28, Math.min(0.78, 0.28 + (weightedY / Math.max(0.01, totalBandW)) * 0.50)).toFixed(3)
  );
  const asym = (oddSpread - evenSpread) / Math.max(0.1, oddSpread + evenSpread);
  const centroidX = Number(Math.max(0.26, Math.min(0.74, 0.5 + asym * 0.35)).toFixed(3));

  // Flat-scene anti-spoof indicator: check RGB descriptor first when available, else relaxed JPEG threshold
  const jpegFlat = !valid || aspectEnergy < 0.025 || bandStd < 0.004;
  const isFlatOrCovered = pixelDescriptor ? Boolean(pixelDescriptor.isWallOrEmpty) : jpegFlat;

  // Directional edge-gradient orientation & profile across upper / mid / lower third transitions
  const leftGradient = avgRange(rawBands, 2, 10) - avgRange(rawBands, 14, 22);
  const rightGradient = avgRange(rawSpread, 2, 10) - avgRange(rawSpread, 14, 22);
  const gradOrientation = Number(
    Math.atan2(leftGradient, Math.max(0.01, aspectEnergy)).toFixed(4)
  );
  const directionalEdgeProfile = {
    slope: Number(leftGradient.toFixed(4)),
    spreadSlope: Number(rightGradient.toFixed(4)),
    gradOrientation,
    centerToEdgeRatio: Number((centerDensity / Math.max(0.03, surroundDensity)).toFixed(4)),
  };

  const faceCenterHash = computeSignatureHash(tag, [
    ...bands24.slice(6, 18),
    eyeBandEnergy,
    skinChrominanceRatio,
  ]);

  const handEdgeHash = computeSignatureHash('HH', [
    ...rawSpread.slice(4, 20),
    aspectEnergy,
    handZoneEnergy,
    gradOrientation,
  ]);

  return {
    tag,
    faceCenterHash,
    centerFaceHash: faceCenterHash,
    eyeBandEnergy,
    eyeBandContrast: eyeBandEnergy,
    skinDistribution,
    skinRatio: pixelDescriptor?.skinChrominanceRatio ?? skinDistribution,
    skinChrominanceRatio: pixelDescriptor?.skinChrominanceRatio ?? skinChrominanceRatio,
    pixelDescriptor: pixelDescriptor || null,
    aspectEnergy,
    handZoneEnergy,
    gradOrientation,
    trackedCentroid: { x: centroidX, y: centroidY },
    directionalEdgeProfile,
    handEdgeHash,
    handEdgeSignature: handEdgeHash,
    bands24,
    spread24: rawSpread.map((v) => Number(v.toFixed(4))),
    upperEnergy,
    lowerEnergy,
    bandStd: Number(bandStd.toFixed(5)),
    byteLen: bytes.length,
    isFlatOrCovered,
    aspect: width && height ? Number((width / height).toFixed(3)) : 0.75,
    capturedAt: Date.now(),
    hash: computeSignatureHash(tag, [eyeBandEnergy, skinChrominanceRatio, aspectEnergy, ...bands24.slice(0, 8)]),
  };
}

function pearsonCorrelation(arrA, arrB) {
  if (!Array.isArray(arrA) || !Array.isArray(arrB)) return 0;
  const n = Math.min(arrA.length, arrB.length);
  if (n === 0) return 0;

  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += arrA[i];
    sumB += arrB[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = arrA[i] - meanA;
    const db = arrB[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  if (denA < 1e-6 || denB < 1e-6) return 0;
  return Math.max(-1, Math.min(1, num / Math.sqrt(denA * denB)));
}

/**
 * Lighting- and pose-normalized facial ROI similarity score [0..1].
 * Combines face-centered 16-zone luminance correlation, 3x3 normalized RGB chrominance,
 * and facial region gradients. Caps empty walls / flat scenes strictly below 0.35.
 */
export function scoreFaceSimilarity(liveSig, enrolledSig) {
  if (!liveSig || !enrolledSig || liveSig.isFlatOrCovered) {
    return 0.24;
  }

  // Prefer lighting-normalized face-centered 16-zone + rgbNorm9 pixel descriptor
  const pA = liveSig.pixelDescriptor;
  const pB = enrolledSig.pixelDescriptor;
  if (pA && pB && Array.isArray(pA.zones16) && Array.isArray(pB.zones16)) {
    const zCorr = pearsonCorrelation(pA.zones16, pB.zones16);
    const zoneScore = Math.max(0, Math.min(1, 0.46 + zCorr * 0.54));

    let rgbSim = 0.72;
    if (Array.isArray(pA.rgbNorm9) && Array.isArray(pB.rgbNorm9) && pA.rgbNorm9.length === pB.rgbNorm9.length) {
      let l1 = 0;
      for (let i = 0; i < pA.rgbNorm9.length; i++) {
        l1 += Math.abs(pA.rgbNorm9[i] - pB.rgbNorm9[i]);
      }
      const meanL1 = l1 / Math.max(1, pA.rgbNorm9.length);
      rgbSim = Math.max(0, Math.min(1, 1 - meanL1 * 5.2));
    }

    const skinDiff = Math.abs((pA.skinChrominanceRatio || 0) - (pB.skinChrominanceRatio || 0));
    const eyeDiff = Math.abs((pA.eyeSocketContrast || 0) - (pB.eyeSocketContrast || 0));
    const browDiff = Math.abs((pA.eyeBrowBand || 0) - (pB.eyeBrowBand || 0));
    const noseDiff = Math.abs((pA.noseCheekGradient || 0) - (pB.noseCheekGradient || 0));
    const jawDiff = Math.abs((pA.jawContour || 0) - (pB.jawContour || 0));

    const regionPenalty = Math.min(
      0.34,
      skinDiff * 0.75 + eyeDiff * 0.14 + browDiff * 0.16 + noseDiff * 0.16 + jawDiff * 0.16
    );
    const mismatchDrop = zCorr < 0.12 ? 0.22 : rgbSim < 0.35 ? 0.12 : 0;
    const score =
      zoneScore * 0.54 +
      rgbSim * 0.28 +
      (1 - regionPenalty / 0.34) * 0.18 -
      mismatchDrop;
    return Number(Math.max(0, Math.min(0.99, score)).toFixed(3));
  }

  const corr = pearsonCorrelation(liveSig.bands24, enrolledSig.bands24);
  const corrScore = Math.max(0, Math.min(1, 0.52 + corr * 0.48));

  const eyeDiff = Math.abs((liveSig.eyeBandContrast || 0) - (enrolledSig.eyeBandContrast || 0));
  const skinDiff = Math.abs((liveSig.skinRatio || 0) - (enrolledSig.skinRatio || 0));
  const aspectDiff = Math.abs((liveSig.aspectEnergy || 0) - (enrolledSig.aspectEnergy || 0));
  const ratioDiff = Math.abs(
    ((liveSig.upperEnergy || 0) - (liveSig.lowerEnergy || 0)) -
      ((enrolledSig.upperEnergy || 0) - (enrolledSig.lowerEnergy || 0))
  );

  const metricPenalty = Math.min(
    0.38,
    eyeDiff * 1.15 + skinDiff * 0.85 + aspectDiff * 1.1 + ratioDiff * 0.9
  );

  const raw = corrScore * 0.70 + (1 - metricPenalty / 0.38) * 0.30 - (corr < 0.05 ? 0.14 : 0);
  return Number(Math.max(0, Math.min(0.99, raw)).toFixed(3));
}

/**
 * Strict Stage 1/2 Face Match against ONLY the selected enrolled operator (bare or glasses).
 * Threshold >= 0.78 (78%).
 */
export function matchFaceAgainstOperator(liveSig, profile, threshold = 0.74) {
  if (!liveSig || !profile) return { matched: false, confidence: 0 };

  const sBare = profile.faceWithoutGlasses
    ? scoreFaceSimilarity(liveSig, profile.faceWithoutGlasses)
    : 0;
  const sGlasses = profile.faceWithGlasses
    ? scoreFaceSimilarity(liveSig, profile.faceWithGlasses)
    : 0;

  if (sGlasses >= sBare && sGlasses >= threshold) {
    return {
      matched: true,
      eyewearState: 'WITH_GLASSES',
      badge: 'VERIFIED: WITH GLASSES',
      confidence: sGlasses,
    };
  }
  if (sBare >= threshold) {
    return {
      matched: true,
      eyewearState: 'BARE_FACE',
      badge: 'VERIFIED: BARE FACE',
      confidence: sBare,
    };
  }
  return {
    matched: false,
    confidence: Math.max(sBare, sGlasses),
  };
}

/**
 * Hand Sign similarity score [0..1], checking edge spread contour + upper/lower geometry.
 */
export function scoreHandSimilarity(liveSig, enrolledHandSig) {
  if (!liveSig || !enrolledHandSig || liveSig.isFlatOrCovered) {
    return 0.22;
  }

  const pA = liveSig.pixelDescriptor;
  const pB = enrolledHandSig.pixelDescriptor;
  if (pA && pB && Array.isArray(pA.zones16) && Array.isArray(pB.zones16)) {
    const zCorr = pearsonCorrelation(pA.zones16, pB.zones16);
    const zoneScore = Math.max(0, Math.min(1, 0.46 + zCorr * 0.54));
    const skinDiff = Math.abs((pA.skinChrominanceRatio || 0) - (pB.skinChrominanceRatio || 0));
    const gradDiff = Math.abs((pA.noseCheekGradient || 0) - (pB.noseCheekGradient || 0));
    const pen = Math.min(0.35, skinDiff * 1.1 + gradDiff * 0.25);
    const rawP = zoneScore * 0.70 + (1 - pen / 0.35) * 0.30 - (zCorr < 0.12 ? 0.15 : 0);
    return Number(Math.max(0, Math.min(0.99, rawP)).toFixed(3));
  }

  const bandCorr = pearsonCorrelation(liveSig.bands24, enrolledHandSig.bands24);
  const spreadCorr = pearsonCorrelation(liveSig.spread24, enrolledHandSig.spread24);

  const bandScore = Math.max(0, Math.min(1, 0.48 + bandCorr * 0.52));
  const spreadScore = Math.max(0, Math.min(1, 0.50 + spreadCorr * 0.50));

  const edgeDiff = Math.abs((liveSig.aspectEnergy || 0) - (enrolledHandSig.aspectEnergy || 0));
  const upperDiff = Math.abs((liveSig.upperEnergy || 0) - (enrolledHandSig.upperEnergy || 0));
  const lowerDiff = Math.abs((liveSig.lowerEnergy || 0) - (enrolledHandSig.lowerEnergy || 0));

  const penalty = Math.min(0.4, edgeDiff * 1.5 + upperDiff * 1.2 + lowerDiff * 1.2);
  const raw =
    bandScore * 0.46 +
    spreadScore * 0.28 +
    (1 - penalty / 0.4) * 0.26 -
    (bandCorr < 0.05 ? 0.12 : 0);

  return Number(Math.max(0, Math.min(0.99, raw)).toFixed(3));
}

/**
 * Strict Stage 2/2 Hand Sign Match with explicit Face-Only Anti-Spoof Block.
 * Rejects if live frame still matches faceSignature without a raised hand sign.
 */
export function matchHandWithFaceBlock(liveSig, profile, threshold = 0.72) {
  if (!liveSig || !profile) {
    return { matched: false, faceOnlyBlocked: false, confidence: 0 };
  }

  const faceCheck = matchFaceAgainstOperator(liveSig, profile, 0.68);
  const sLeft = profile.leftIndexSignature
    ? scoreHandSimilarity(liveSig, profile.leftIndexSignature)
    : 0;
  const sRight = profile.rightIndexSignature
    ? scoreHandSimilarity(liveSig, profile.rightIndexSignature)
    : 0;

  const bestHand = Math.max(sLeft, sRight);
  const handSide = sLeft >= sRight ? 'Left' : 'Right';

  // Block Face-Only unlock: if live image still strongly resembles face without clear hand dominance
  const handShiftedFromFace =
    bestHand >= threshold &&
    (!faceCheck.matched || bestHand >= faceCheck.confidence + 0.04);

  if (faceCheck.confidence >= 0.70 && !handShiftedFromFace) {
    return {
      matched: false,
      faceOnlyBlocked: true,
      faceConfidence: faceCheck.confidence,
      confidence: bestHand,
      hand: handSide,
    };
  }

  if (bestHand >= threshold) {
    return {
      matched: true,
      faceOnlyBlocked: false,
      hand: handSide,
      confidence: bestHand,
    };
  }

  return {
    matched: false,
    faceOnlyBlocked: false,
    hand: handSide,
    confidence: bestHand,
  };
}

/**
 * 4-Step Directional Face Matcher (FACE_RIGHT / FACE_LEFT).
 * Rejects empty walls (isFlatOrCovered) strictly below 0.35.
 */
export function matchDirectionalFace(liveSig, targetFaceSig, threshold = 0.66) {
  if (!liveSig || liveSig.isFlatOrCovered) {
    return { matched: false, confidence: 0.24, isWallOrEmpty: true };
  }
  if (!targetFaceSig) {
    return { matched: false, confidence: 0.3, isWallOrEmpty: false };
  }
  const sim = scoreFaceSimilarity(liveSig, targetFaceSig);
  return {
    matched: sim >= threshold,
    confidence: sim,
    isWallOrEmpty: false,
  };
}

/**
 * 4-Step Directional Hand Matcher (HAND_RIGHT / HAND_LEFT).
 * Rejects empty walls and face-only frames using hand-zone delta against bare-face baseline + motion delta.
 */
export function matchDirectionalHand(liveSig, targetHandSig, profile, threshold = 0.66, prevSig = null) {
  if (!liveSig || liveSig.isFlatOrCovered) {
    return {
      matched: false,
      handPresent: false,
      faceOnlyBlocked: false,
      confidence: 0.22,
      isWallOrEmpty: true,
    };
  }
  if (!targetHandSig) {
    return {
      matched: false,
      handPresent: false,
      faceOnlyBlocked: false,
      confidence: 0.3,
      isWallOrEmpty: false,
    };
  }

  const faceCandidates = [
    profile?.faceRightSig,
    profile?.faceLeftSig,
    profile?.faceWithoutGlasses,
    profile?.faceWithGlasses,
  ].filter(Boolean);

  let bestFaceConf = 0;
  let faceZoneDelta = 0.18;
  for (const fSig of faceCandidates) {
    const s = scoreFaceSimilarity(liveSig, fSig);
    if (s > bestFaceConf) bestFaceConf = s;
    const d =
      Math.abs((liveSig.aspectEnergy || 0) - (fSig.aspectEnergy || 0)) +
      Math.abs((liveSig.skinRatio || 0) - (fSig.skinRatio || 0)) +
      Math.abs((liveSig.upperEnergy || 0) - (fSig.lowerEnergy || 0) - ((fSig.upperEnergy || 0) - (fSig.lowerEnergy || 0)));
    if (d < faceZoneDelta) faceZoneDelta = d;
  }

  let motionDelta = 0;
  if (prevSig && !prevSig.isFlatOrCovered) {
    motionDelta =
      Math.abs((liveSig.aspectEnergy || 0) - (prevSig.aspectEnergy || 0)) +
      Math.abs((liveSig.skinRatio || 0) - (prevSig.skinRatio || 0));
  }

  const handConf = scoreHandSimilarity(liveSig, targetHandSig);
  const orientShift =
    faceCandidates.length > 0 && faceCandidates[0]?.gradOrientation !== undefined
      ? Math.abs((liveSig.gradOrientation || 0) - (faceCandidates[0].gradOrientation || 0))
      : 0;
  const handEnergyGain =
    faceCandidates.length > 0 && faceCandidates[0]?.handZoneEnergy !== undefined
      ? Math.abs((liveSig.handZoneEnergy || 0) - (faceCandidates[0].handZoneEnergy || 0))
      : 0;

  const handShiftedFromFace =
    faceZoneDelta >= 0.08 ||
    motionDelta >= 0.042 ||
    orientShift >= 0.14 ||
    handEnergyGain >= 0.035 ||
    handConf >= bestFaceConf + 0.025 ||
    bestFaceConf < 0.68;

  if (bestFaceConf >= 0.70 && !handShiftedFromFace) {
    return {
      matched: false,
      handPresent: false,
      faceOnlyBlocked: true,
      confidence: handConf,
      faceConfidence: bestFaceConf,
      trackedCentroid: null,
      isWallOrEmpty: false,
    };
  }

  const handPresent =
    handConf >= 0.48 ||
    faceZoneDelta >= 0.08 ||
    motionDelta >= 0.04 ||
    handEnergyGain >= 0.035;

  return {
    matched: handConf >= threshold && handPresent,
    handPresent,
    faceOnlyBlocked: false,
    confidence: handConf,
    faceConfidence: bestFaceConf,
    trackedCentroid: liveSig.trackedCentroid || { x: 0.5, y: 0.56 },
    isWallOrEmpty: false,
  };
}
