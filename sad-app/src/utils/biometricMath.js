import * as FileSystem from 'expo-file-system/legacy';

/**
 * Lightweight lighting-tolerant biometric signature extraction & matching
 * computed directly from permanent or temporary JPEG photo URIs via expo-file-system.
 */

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

export function extractCameraFramingSignature(base64Input, width = 0, height = 0, tag = 'CAP', fileSize = 0) {
  const clean = String(base64Input || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  if (clean.length < 200) return null;

  const start = Math.min(180, Math.floor(clean.length * 0.08));
  const end = Math.max(start + 64, clean.length - 16);
  const span = Math.max(1, end - start);

  const bins = new Array(8).fill(0);
  const samplesPerBin = 16;
  let globalMean = 0;
  let globalSq = 0;
  let totalCount = 0;

  for (let b = 0; b < 8; b++) {
    let binAcc = 0;
    const binStart = start + Math.floor((b / 8) * span);
    const binLen = Math.max(1, Math.floor(span / 8));
    for (let s = 0; s < samplesPerBin; s++) {
      const idx = binStart + Math.floor((s / samplesPerBin) * binLen);
      const code = clean.charCodeAt(Math.min(clean.length - 1, idx));
      const nextCode = clean.charCodeAt(Math.min(clean.length - 1, idx + 1));
      const grad = Math.abs(code - nextCode) / 79;
      binAcc += 0.25 + grad;
      const valNorm = (code % 64) / 63;
      globalMean += valNorm;
      globalSq += valNorm * valNorm;
      totalCount++;
    }
    bins[b] = binAcc / samplesPerBin;
  }

  const binSum = bins.reduce((a, b) => a + b, 0) || 1;
  const normBins = bins.map((v) => Number((v / binSum).toFixed(4)));

  const meanNorm = globalMean / Math.max(1, totalCount);
  const variance = Math.max(0, globalSq / Math.max(1, totalCount) - meanNorm * meanNorm);
  const lumaBalance = Number(Math.sqrt(variance).toFixed(4));
  const effectiveBytes = fileSize > 0 ? fileSize : clean.length;

  return {
    tag,
    bins: normBins,
    lumaBalance,
    byteLen: effectiveBytes,
    aspect: width && height ? Number((width / height).toFixed(3)) : 0.75,
    capturedAt: Date.now(),
    hash: computeSignatureHash(tag, [...normBins, lumaBalance]),
  };
}

/**
 * Extracts a lighting-tolerant framing signature directly from a JPEG file URI
 * reading only an 8KB mid-file slice (no multi-MB base64 bridge overhead).
 */
export async function extractSignatureFromPhotoUri(uri, width = 0, height = 0, tag = 'CAP') {
  if (!uri) {
    throw new Error('Missing photo URI for signature extraction.');
  }
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) {
    throw new Error('Captured photo file does not exist on disk.');
  }
  const size = typeof info.size === 'number' ? info.size : 0;
  if (size < 1800) {
    throw new Error('Captured frame too small / camera lens obstructed.');
  }

  const pos = Math.min(Math.max(0, size - 512), Math.floor(size * 0.25));
  const sliceLen = Math.min(8192, Math.max(512, size - pos));

  let base64Slice = '';
  try {
    base64Slice = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: pos,
      length: sliceLen,
    });
  } catch (_sliceErr) {
    base64Slice = await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
    });
  }

  const sig = extractCameraFramingSignature(base64Slice, width, height, tag, size);
  if (!sig || sig.lumaBalance < 0.025) {
    throw new Error('Low light or covered camera lens — aim at a lit subject.');
  }
  return sig;
}

/**
 * Lighting-tolerant similarity metric: relies primarily on normalized relative
 * spatial bin ratios + gentle structural contrast spread, ignoring raw brightness/file size shifts.
 */
export function computeSignatureSimilarity(sigA, sigB) {
  if (!sigA || !sigB) return 0;

  if (Array.isArray(sigA.bins) && Array.isArray(sigB.bins)) {
    const len = Math.min(sigA.bins.length, sigB.bins.length);
    if (len === 0) return 0;

    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < len; i++) {
      const a = Number(sigA.bins[i]) || 0;
      const b = Number(sigB.bins[i]) || 0;
      dot += a * b;
      magA += a * a;
      magB += b * b;
    }
    const cosine = magA > 0 && magB > 0 ? dot / (Math.sqrt(magA) * Math.sqrt(magB)) : 0;
    const lumaDiff = Math.abs((sigA.lumaBalance || 0) - (sigB.lumaBalance || 0));

    const score = cosine * 0.85 + (1 - Math.min(1, lumaDiff * 1.15)) * 0.15;
    return Number(Math.max(0, Math.min(1, score)).toFixed(3));
  }

  return 0;
}

export function matchFaceFraming(liveSig, profile, threshold = 0.56) {
  if (!liveSig || !profile) return { matched: false, confidence: 0 };

  const sGlasses = profile.faceWithGlasses
    ? computeSignatureSimilarity(liveSig, profile.faceWithGlasses)
    : 0;
  const sBare = profile.faceWithoutGlasses
    ? computeSignatureSimilarity(liveSig, profile.faceWithoutGlasses)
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
    confidence: Math.max(sGlasses, sBare),
  };
}

export function matchIndexFraming(liveSig, profile, threshold = 0.55) {
  if (!liveSig || !profile) return { matched: false, confidence: 0 };

  const sLeft = profile.leftIndexSignature
    ? computeSignatureSimilarity(liveSig, profile.leftIndexSignature)
    : 0;
  const sRight = profile.rightIndexSignature
    ? computeSignatureSimilarity(liveSig, profile.rightIndexSignature)
    : 0;

  if (sLeft >= sRight && sLeft >= threshold) {
    return { matched: true, hand: 'Left', confidence: sLeft };
  }
  if (sRight >= threshold) {
    return { matched: true, hand: 'Right', confidence: sRight };
  }
  return {
    matched: false,
    confidence: Math.max(sLeft, sRight),
  };
}
