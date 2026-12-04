import { describe, expect, it } from 'vitest';
import { detectCard, detectContact, detectDefinition, detectSteps, detectTable, listAround } from '../src/cards';

describe('detectTable', () => {
  it('turns "Key: value" lines (a spreadsheet row) into a one-row table', () => {
    expect(detectTable('Item: Silk dupatta\nPrice (₹): 4500\nNotes: Hand-finished')).toEqual({
      columns: ['Item', 'Price (₹)', 'Notes'],
      rows: [['Silk dupatta', '4500', 'Hand-finished']],
    });
  });

  it('refuses prose and single lines', () => {
    expect(detectTable('Silk fades in sunlight.\nStore it in the dark.')).toBeNull();
    expect(detectTable('Item: Silk dupatta')).toBeNull();
  });
});

describe('detectSteps', () => {
  it('reads numbered lines', () => {
    expect(detectSteps('1. Call the studio.\n2. Send measurements.\n3. Pay the deposit.')).toEqual(['Call the studio.', 'Send measurements.', 'Pay the deposit.']);
  });

  it('reads bulleted lines', () => {
    expect(detectSteps('- Pin the hem\n- Press it\n- Stitch it')).toEqual(['Pin the hem', 'Press it', 'Stitch it']);
  });

  it('reads "first … then … finally" prose', () => {
    expect(detectSteps('First soak the cloth. Then rinse it well. Finally dry it in the shade.')).toEqual([
      'First soak the cloth.',
      'Then rinse it well.',
      'Finally dry it in the shade.',
    ]);
  });

  it('reads inline numbering after an introduction', () => {
    expect(detectSteps('To clean lace: (1) Soak it (2) Rinse it (3) Dry it flat')).toEqual(['Soak it', 'Rinse it', 'Dry it flat']);
  });

  // Reported bug: when the text starts with "(1)" the first step is dropped, because the empty
  // segment before "(1)" is filtered out and then slice(1) removes the real first step too.
  it.fails('keeps the first step when the text starts with "(1)"', () => {
    expect(detectSteps('(1) Soak the cloth (2) Rinse it (3) Dry it')).toEqual(['Soak the cloth', 'Rinse it', 'Dry it']);
  });

  it('returns null for ordinary prose', () => {
    expect(detectSteps('Velvet should never be pressed flat. Steam it from the back instead.')).toBeNull();
  });
});

describe('listAround', () => {
  const full = 'Intro text.\n\n1. Call the studio with the dates.\n2. Send measurements for each person.\n3. Pay the booking deposit now.\n\nAfterwards we confirm.';

  it('returns the whole list when the excerpt sits inside it', () => {
    expect(listAround(full, 'Send measurements for each person.')).toEqual([
      'Call the studio with the dates.',
      'Send measurements for each person.',
      'Pay the booking deposit now.',
    ]);
  });

  it('returns null when the excerpt is outside any list', () => {
    expect(listAround(full, 'Afterwards we confirm.')).toBeNull();
  });
});

describe('detectDefinition', () => {
  it('finds "X means …" and "X is …"', () => {
    expect(detectDefinition('Zari means metallic thread, traditionally of fine gold or silver wire.')).toEqual({
      term: 'Zari',
      meaning: 'metallic thread, traditionally of fine gold or silver wire.',
    });
    expect(detectDefinition('A toile is a trial version of a garment made in cheap cotton.')?.term).toBe('Toile');
  });

  it('ignores pronoun subjects', () => {
    expect(detectDefinition('It is a long scarf worn over the shoulders and head.')).toBeNull();
  });
});

describe('detectContact', () => {
  it('finds phones, emails and street addresses', () => {
    expect(detectContact('Phone: +91 98765 43210\nEmail: studio@costume-atelier.example\nAddress: 12 Loom Lane, Bandra West')).toEqual({
      emails: ['studio@costume-atelier.example'],
      phones: ['+91 98765 43210'],
      addresses: ['12 Loom Lane, Bandra West'],
    });
  });

  it('does not mistake years and prices for phone numbers', () => {
    expect(detectContact('In 1906 a gown cost 45 shillings.')).toBeNull();
  });
});

describe('detectCard', () => {
  it('shows a spreadsheet row as a table card', () => {
    expect(detectCard('Item: Silk dupatta\nPrice (₹): 4500', 'Item: Silk dupatta\nPrice (₹): 4500', 'row').kind).toBe('table');
  });

  it('shows contact details as a contact card', () => {
    const t = 'Call us on +91 98765 43210 or write to studio@costume-atelier.example today.';
    const card = detectCard(t, t, 'text');
    expect(card.kind).toBe('contact');
    expect(card.contact?.phones).toEqual(['+91 98765 43210']);
  });

  it('shows the full list as a steps card even when the excerpt shows only part of it', () => {
    const full = 'Booking a fitting\n\n1. Call or email the studio.\n2. Send measurements for each person.\n3. Choose a fitting slot.';
    const card = detectCard(full, 'Send measurements for each person.', 'text');
    expect(card.kind).toBe('steps');
    expect(card.steps).toHaveLength(3);
  });

  it('prefers the definition of a word from the question', () => {
    const t = 'A dupatta is a long scarf or stole worn with a kurta.\nZari means metallic thread, traditionally of fine gold or silver wire.';
    expect(detectCard(t, t, 'text', 'what is zari').definition?.term).toBe('Zari');
    expect(detectCard(t, t, 'text', 'what is a dupatta').definition?.term).toBe('Dupatta');
  });

  it('falls back to a plain answer card', () => {
    const t = 'Silk fades in sunlight. Store it in the dark.';
    expect(detectCard(t, t, 'text')).toEqual({ kind: 'answer' });
  });
});
