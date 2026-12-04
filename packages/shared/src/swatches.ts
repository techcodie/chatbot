/**
 * Fabric swatches used to show categories. Each swatch is drawn with two colours and a weave
 * pattern; the widget and dashboard render them with CSS gradients, so no images are needed.
 */
export type Weave = 'plain' | 'twill' | 'satin' | 'brocade' | 'check' | 'ikat' | 'block' | 'khadi';

export interface Swatch {
  id: string;
  name: string;
  base: string;
  thread: string;
  weave: Weave;
}

export const SWATCHES: Swatch[] = [
  { id: 'velvet', name: 'Velvet', base: '#5B1F3A', thread: '#8E3A5E', weave: 'satin' },
  { id: 'linen', name: 'Linen', base: '#CDBF9F', thread: '#E5DAC0', weave: 'plain' },
  { id: 'brocade', name: 'Brocade', base: '#6E4B16', thread: '#D9B45A', weave: 'brocade' },
  { id: 'indigo', name: 'Indigo', base: '#1F2F5C', thread: '#5470A8', weave: 'twill' },
  { id: 'madras', name: 'Madras', base: '#8C2F23', thread: '#E0A43A', weave: 'check' },
  { id: 'ikat', name: 'Ikat', base: '#2E5B52', thread: '#E7C77F', weave: 'ikat' },
  { id: 'block', name: 'Block-print', base: '#F1E6CF', thread: '#B4532A', weave: 'block' },
  { id: 'khadi', name: 'Khadi', base: '#E9E1CF', thread: '#B9AE93', weave: 'khadi' },
  { id: 'silk', name: 'Raw silk', base: '#B98A3E', thread: '#E9CF8E', weave: 'satin' },
  { id: 'denim', name: 'Denim', base: '#2B3E5C', thread: '#9AAAC2', weave: 'twill' },
];

export const SWATCH_IDS = SWATCHES.map((s) => s.id);

export function swatchById(id: string | null | undefined): Swatch {
  return SWATCHES.find((s) => s.id === id) ?? SWATCHES[1]!;
}

/** CSS background for a swatch: layered gradients that read as woven cloth at small sizes. */
export function swatchBackground(id: string | null | undefined): string {
  const s = swatchById(id);
  const { base, thread } = s;
  switch (s.weave) {
    case 'twill':
      return `repeating-linear-gradient(45deg, ${thread}55 0 2px, transparent 2px 6px), ${base}`;
    case 'satin':
      return `linear-gradient(135deg, ${thread}66, transparent 60%), repeating-linear-gradient(90deg, ${thread}22 0 1px, transparent 1px 4px), ${base}`;
    case 'brocade':
      return `radial-gradient(circle at 25% 25%, ${thread}aa 0 2px, transparent 3px) 0 0/12px 12px, radial-gradient(circle at 75% 75%, ${thread}77 0 1.5px, transparent 2.5px) 0 0/12px 12px, ${base}`;
    case 'check':
      return `repeating-linear-gradient(0deg, ${thread}66 0 3px, transparent 3px 12px), repeating-linear-gradient(90deg, ${thread}66 0 3px, transparent 3px 12px), ${base}`;
    case 'ikat':
      return `repeating-linear-gradient(90deg, transparent 0 6px, ${thread}88 6px 8px, transparent 8px 14px), linear-gradient(0deg, ${base}, ${base})`;
    case 'block':
      return `radial-gradient(circle at 50% 50%, ${thread} 0 2px, transparent 2.5px) 0 0/10px 10px, ${base}`;
    case 'khadi':
      return `repeating-linear-gradient(0deg, ${thread}55 0 1px, transparent 1px 3px), repeating-linear-gradient(90deg, ${thread}44 0 1px, transparent 1px 4px), ${base}`;
    case 'plain':
    default:
      return `repeating-linear-gradient(0deg, ${thread}66 0 1px, transparent 1px 3px), repeating-linear-gradient(90deg, ${thread}55 0 1px, transparent 1px 3px), ${base}`;
  }
}
