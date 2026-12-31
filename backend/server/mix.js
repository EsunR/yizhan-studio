import { mixLevels, usesRNNoise } from '../../shared/mix.js';
import { check } from './db.js';

// Empty means narration only. Both percentages are linear gains, in speech / gap order.
export function originalMix(value = '') {
  if (value === '') return '';
  check(
    typeof value === 'string' && /^(?:rnnoise:)?(100|[1-9]?\d),(100|[1-9]?\d)$/.test(value),
    '原声音量须为 0 到 100 的整数',
  );
  const [speech, gap] = mixLevels(value);
  check(speech <= gap, '配音时的原声音量不能高于间隙音量');
  return value;
}

export function mixArgs(mix) {
  return mix ? ['--original-mix', originalMix(mix)] : [];
}

export function renderName(voice, mix) {
  if (!originalMix(mix)) return voice;
  return voice + (usesRNNoise(mix) ? '-RNNoise' : '-原声') + mixLevels(mix).join('-');
}
