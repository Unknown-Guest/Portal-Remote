// What the other device may ask of the picture and sound, kept within sensible limits.
const PRESETS = { sharp: { height: 0, mbps: 40 }, balanced: { height: 0, mbps: 25 }, smooth: { height: 1080, mbps: 20 } };
const HEIGHTS = [0, 1440, 1080, 720];

function clean(q = {}) {
  const preset = Object.hasOwn(PRESETS, q?.preset) ? q.preset : 'sharp';
  return {
    preset,
    height: HEIGHTS.includes(q?.height) ? q.height : PRESETS[preset].height,
    fps: q?.fps === 30 ? 30 : 60,
    mbps: Number.isFinite(q?.mbps) ? Math.min(80, Math.max(3, Math.round(q.mbps))) : PRESETS[preset].mbps,
    sound: q?.sound !== false,
    speakers: q?.speakers !== false,
    sharpen: q?.sharpen !== false,
  };
}
// Sharp uses a different video format from the others, and sound is chosen when capture starts.
const restarts = (a, b) => (a.preset === 'sharp') !== (b.preset === 'sharp') || a.sharpen !== b.sharpen || a.sound !== b.sound || a.speakers !== b.speakers;
module.exports = { clean, restarts };
