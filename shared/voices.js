export const manualVoices = ['cedar', 'marin', 'alloy', 'coral', 'ash'];
export const defaultVoice = 'custom';
export const voices = ['custom', ...manualVoices, 'adaptive'];
export function voiceName(id) {
  if (id === 'adaptive') return '原声自适应';
  if (id === 'custom') return '智能定制音色';
  if (id === 'original') return '原声';
  return id[0].toUpperCase() + id.slice(1);
}
