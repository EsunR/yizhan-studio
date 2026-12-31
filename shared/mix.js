// Keep the original "speech,gap" representation for existing dynamic mixes.
export const rnPrefix = 'rnnoise:';
export function usesRNNoise(mix) {
  return !!mix && mix.startsWith(rnPrefix);
}

export function mixLevels(mix) {
  return (usesRNNoise(mix) ? mix.slice(rnPrefix.length) : mix).split(',').map(Number);
}

export function mixLabel(mix) {
  if (!mix) return '仅中文配音';
  const [low, high] = mixLevels(mix);
  return (
    (usesRNNoise(mix) ? 'RNNoise + 动态混音' : '动态压低原声') + ' · ' + low + '% / ' + high + '%'
  );
}
