export * from './brand';
export * from './types';
export * from './themes';
export * from './swatches';
export * from './color';
export * from './patterns';
export * from './plans';
export * from './billing';
export * from './pricing-copy';

/** Built-in synonym pairs; owners add their own per bot. Each group is treated as equivalent. */
export const BUILTIN_SYNONYMS: string[][] = [
  ['trousers', 'pants', 'slacks'],
  ['hem', 'hemline'],
  ['waistcoat', 'vest'],
  ['jumper', 'sweater', 'pullover'],
  ['dupatta', 'chunni', 'odhni'],
  ['saree', 'sari'],
  ['kurta', 'kurti'],
  ['lehenga', 'ghagra'],
  ['sherwani', 'achkan'],
  ['petticoat', 'underskirt'],
  ['blouse', 'choli'],
  ['colour', 'color'],
  ['grey', 'gray'],
  ['jewellery', 'jewelry'],
  ['rent', 'rental', 'hire'],
  ['price', 'cost', 'rate', 'charges'],
  ['stain', 'spot'],
  ['wash', 'launder'],
  ['corset', 'stays'],
  ['shoes', 'footwear'],
  ['fabric', 'cloth', 'textile'],
  ['tailor', 'dressmaker', 'seamstress'],
  ['outfit', 'attire'],
  ['shop', 'store', 'boutique'],
  ['hours', 'timings'],
];
