import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { VISOR_HTML } from './src/utils/visorHtml.js';
import { extractMultiZoneFingerprint, matchDirectionalFace, matchDirectionalHand } from './src/utils/biometricMath.js';

const require = createRequire(import.meta.url);
const parser = require('@babel/parser');

function walk(dir) {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(walk(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const files = [path.resolve('App.js'), ...walk(path.resolve('src'))];
let pureCount = 0;
for (const f of files) {
  const code = fs.readFileSync(f, 'utf8');
  parser.parse(code, { sourceType: 'module', plugins: ['jsx'] });
  if (!f.includes('components') && !f.includes('context') && !f.endsWith('App.js') && !f.includes('hooks')) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    pureCount++;
  }
}
console.log('SYNTAX_OK pure_node=' + pureCount + ' babel_all=' + files.length);

const m = VISOR_HTML.match(/<script type="module">([\s\S]*?)<\/script>/);
if (!m) throw new Error('No script tag found in VISOR_HTML');
fs.writeFileSync('.tmp_visor_check.mjs', m[1]);
try {
  execFileSync(process.execPath, ['--check', '.tmp_visor_check.mjs'], { stdio: 'inherit' });
} finally {
  if (fs.existsSync('.tmp_visor_check.mjs')) fs.unlinkSync('.tmp_visor_check.mjs');
}
console.log('VISOR_SCRIPT_SYNTAX_OK len=' + m[1].length);

const b64Owner = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6]),
  Buffer.from(Array.from({ length: 1200 }, (_, i) => (i * 29 + 13) % 251)),
]).toString('base64');
const b64Wall = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6]),
  Buffer.alloc(1200, 128),
]).toString('base64');

const ownerEnrolledDesc = {
  zones16: [-0.9,-0.8,-0.8,-0.9, -0.2,0.7,0.7,-0.2, 0.3,1.2,1.1,0.3, -0.4,0.4,0.4,-0.4],
  rgbNorm9: [0.44,0.33, 0.45,0.33, 0.44,0.33, 0.46,0.34, 0.48,0.33, 0.46,0.34, 0.45,0.33, 0.47,0.33, 0.45,0.33],
  eyeBrowBand: -0.85, eyeSocketContrast: 1.0, noseCheekGradient: 0.4, jawContour: 0.0, skinChrominanceRatio: 0.52, isWallOrEmpty: false
};
const ownerTurnedDesc = {
  zones16: [-0.85,-0.7,-0.75,-0.85, -0.1,0.62,0.58,-0.25, 0.25,1.05,0.95,0.2, -0.35,0.32,0.35,-0.38],
  rgbNorm9: [0.43,0.33, 0.44,0.33, 0.43,0.33, 0.45,0.34, 0.47,0.33, 0.45,0.34, 0.44,0.33, 0.46,0.33, 0.44,0.33],
  eyeBrowBand: -0.79, eyeSocketContrast: 0.9, noseCheekGradient: 0.32, jawContour: -0.02, skinChrominanceRatio: 0.47, isWallOrEmpty: false
};
const strangerDesc = {
  zones16: [1.1,0.9,0.8,1.0, 0.2,-1.1,-1.0,0.3, -0.8,-0.9,-0.7,-0.6, 0.9,0.5,0.6,0.8],
  rgbNorm9: [0.33,0.33, 0.32,0.34, 0.34,0.33, 0.35,0.32, 0.33,0.35, 0.32,0.33, 0.34,0.34, 0.35,0.33, 0.33,0.34],
  eyeBrowBand: 0.95, eyeSocketContrast: -1.3, noseCheekGradient: 0.1, jawContour: 0.7, skinChrominanceRatio: 0.12, isWallOrEmpty: false
};
const wallDesc = {
  zones16: new Array(16).fill(0), rgbNorm9: new Array(18).fill(0.33),
  eyeBrowBand:0, eyeSocketContrast:0, noseCheekGradient:0, jawContour:0, skinChrominanceRatio:0.01, isWallOrEmpty: true
};

const fpEnr = extractMultiZoneFingerprint(b64Owner, 240, 180, 'FR', ownerEnrolledDesc);
const fpTurn = extractMultiZoneFingerprint(b64Owner, 240, 180, 'LF', ownerTurnedDesc);
const fpStr = extractMultiZoneFingerprint(b64Owner, 240, 180, 'LF', strangerDesc);
const fpWall = extractMultiZoneFingerprint(b64Wall, 240, 180, 'LF', wallDesc);

const mTurn = matchDirectionalFace(fpTurn, fpEnr, 0.66);
const mStr = matchDirectionalFace(fpStr, fpEnr, 0.66);
const mWall = matchDirectionalFace(fpWall, fpEnr, 0.66);
console.log('BIO_CHECK', JSON.stringify({
  ownerTurnConf: mTurn.confidence,
  ownerTurnMatch: mTurn.matched,
  strangerConf: mStr.confidence,
  strangerMatch: mStr.matched,
  wallConf: mWall.confidence,
  wallEmpty: mWall.isWallOrEmpty
}));
if (!mTurn.matched || mStr.matched || mStr.confidence >= 0.55 || !mWall.isWallOrEmpty) {
  process.exit(2);
}
