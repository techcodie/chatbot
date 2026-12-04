import type { Pattern } from './types';

/** CSS background layers: comma-separated image, size and position lists, one entry per layer. */
export interface PatternLayers {
  image: string;
  size: string;
  position: string;
}

const dot = (ink: string, r: number) => `radial-gradient(circle,${ink} 0 ${r}px,transparent ${r + 0.5}px)`;

/** An oval petal with a soft edge, `w` by `h` pixels across its radii, centred at `at`. */
const petal = (ink: string, w: number, h: number, at: string) => `radial-gradient(${w}px ${h}px at ${at},${ink} 70%,transparent)`;

/**
 * The printed ground for each pattern, drawn in `ink` (a colour or a var()). Gradients only, so nothing
 * is downloaded. The widget's panel and header band, and the dashboard's pattern swatches, all draw
 * from these, so the owner picks exactly what visitors will see.
 */
export function patternLayers(pattern: Pattern, ink: string): PatternLayers {
  switch (pattern) {
    // Tie-dye: large and small dots on a diagonal grid.
    case 'bandhani':
      return { image: `${dot(ink, 1.6)},${dot(ink, 0.9)}`, size: '16px 16px', position: '0 0,8px 8px' };
    // A block-printed rosette (a centre and four petals) with a small dot between rosettes. The petals stay
    // close to their centre, so neighbouring rosettes read as flowers rather than joining into a grid.
    case 'block':
      return {
        image: [dot(ink, 1.5), petal(ink, 1.4, 2.4, '50% 30%'), petal(ink, 1.4, 2.4, '50% 70%'), petal(ink, 2.4, 1.4, '30% 50%'), petal(ink, 2.4, 1.4, '70% 50%'), dot(ink, 1)].join(','),
        size: '18px 18px',
        position: '0 0,0 0,0 0,0 0,0 0,9px 9px',
      };
    // Soft vertical stripes whose edges blur, as resist-dyed threads do.
    case 'ikat':
      return { image: `repeating-linear-gradient(90deg,transparent 0,${ink} 4px 7px,transparent 11px 14px,${ink} 15.5px,transparent 17px 22px)`, size: 'auto', position: '0 0' };
    case 'none':
      return { image: 'none', size: 'auto', position: '0 0' };
    // The original ground: a fine plain weave. Anything unknown gets it too.
    case 'weave':
    default:
      return { image: `repeating-linear-gradient(0deg,${ink} 0 1px,transparent 1px 4px),repeating-linear-gradient(90deg,${ink} 0 1px,transparent 1px 4px)`, size: 'auto', position: '0 0' };
  }
}
