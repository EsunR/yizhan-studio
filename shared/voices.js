export const manualVoices = ['cedar', 'marin', 'alloy', 'coral', 'ash'];
export const voices = ['adaptive', 'custom', ...manualVoices];
export function voiceName(id) {
  if (id === 'adaptive') return '原声自适应';
  if (id === 'custom') return '智能定制音色';
  if (id === 'original') return '原声';
  return id[0].toUpperCase() + id.slice(1);
}
