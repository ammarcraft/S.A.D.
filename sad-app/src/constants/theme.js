// Retro-Futuristic Hacktoberfest-Inspired Modular Block Palette
export const COLORS = {
  bg: '#13161C', // Deep Tactical Charcoal canvas
  block: '#1C2029', // Modular Block surface
  blockAlt: '#232834', // Inner control / elevated block
  border: '#323A48', // Crisp 2px solid border
  shadow: '#0B0D11', // Hard 4px offset shadow
  accent: '#4DB6AC', // Muted Teal-Mint primary
  accentSoft: 'rgba(77, 182, 172, 0.16)',
  amber: '#F4A261', // Warm Retro Amber secondary highlight
  amberSoft: 'rgba(244, 162, 97, 0.16)',
  textPrimary: '#E6E8EC', // Soft Off-White
  textSecondary: '#8E95A2', // Muted Steel
  alert: '#E57373', // Coral alert
  alertSoft: 'rgba(229, 115, 115, 0.16)',
};

export const MODES = [
  {
    id: 'GUARD',
    index: 0,
    code: '01',
    segmentLabel: '01 GUARD',
    telemetryLabel: 'IDLE GUARD // 3 FPS [ECO]',
    fps: 3,
    tier: 'ECO',
  },
  {
    id: 'PC_MOUSE',
    index: 1,
    code: '02',
    segmentLabel: '02 AIR MOUSE',
    telemetryLabel: 'SPATIAL PC // 20 FPS [BOOST]',
    fps: 20,
    tier: 'BOOST',
  },
  {
    id: 'TELEPORT',
    index: 2,
    code: '03',
    segmentLabel: '03 TELEPORT',
    telemetryLabel: 'TELEPORT // 12 FPS [SYNC]',
    fps: 12,
    tier: 'SYNC',
  },
];

export const AVATAR_PRESETS = [
  { id: 'STARK', icon: '⚡', label: '[⚡ STARK]' },
  { id: 'AEGIS', icon: '🛡️', label: '[🛡️ AEGIS]' },
  { id: 'ORACLE', icon: '👁️', label: '[👁️ ORACLE]' },
  { id: 'DAEMON', icon: '🤖', label: '[🤖 DAEMON]' },
  { id: 'VIPER', icon: '🎯', label: '[🎯 VIPER]' },
  { id: 'NOVA', icon: '🔥', label: '[🔥 NOVA]' },
];

export const SENSITIVITY_PRESETS = [
  { value: 0.35, label: '0.35x PRECISION' },
  { value: 0.65, label: '0.65x BALANCED' },
  { value: 1.10, label: '1.10x FAST' },
];

export const DEFAULT_BRIDGE_ADDRESS = 'wss://5cba4e99ef1d82.app.lhr.life';
