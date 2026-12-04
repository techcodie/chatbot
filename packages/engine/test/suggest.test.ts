import { describe, expect, it } from 'vitest';
import { headingQuestion } from '../src/suggest';

describe('headingQuestion', () => {
  it('turns a topic heading into a question, in sentence case where the passage writes the words in lower case', () => {
    expect(headingQuestion('Stain Removal › Iodine', 'Iodine stains on white cotton: soak the iodine stain in starch paste.')).toBe('Tell me about iodine');
    expect(headingQuestion('Iodine', 'Iodine. Soak at once.')).toBe('Tell me about iodine');
    expect(headingQuestion('Glue and Mucilage', 'Remove glue and mucilage with warm water.')).toBe('Tell me about glue and mucilage');
    expect(headingQuestion('Elizabethan Ruffs', 'The Elizabethan ruffs were starched.')).toBe('Tell me about Elizabethan ruffs');
  });

  it('asks "How do I" for a how-to heading', () => {
    expect(headingQuestion('Plain Sewing › How to Make a Buttonhole', 'To make a buttonhole, cut the slit first.')).toBe('How do I make a buttonhole?');
  });

  it('joins a heading that continues its parent', () => {
    expect(headingQuestion('Ruffs › In the Sixteenth Century', 'ruffs grew wider in the sixteenth century')).toBe('Tell me about ruffs in the sixteenth century');
    expect(headingQuestion('In the Sixteenth Century')).toBeNull();
    expect(headingQuestion('Chapter VI › In the Sixteenth Century')).toBeNull();
  });

  it('skips headings that name a part of a book, citations and captions', () => {
    expect(headingQuestion('Exercises and Problems')).toBeNull();
    expect(headingQuestion('Costume › A General Survey')).toBeNull();
    expect(headingQuestion('TENNYSON, _Last Tournament_')).toBeNull();
    expect(headingQuestion('Fig. 12')).toBeNull();
    expect(headingQuestion('Chapter IV')).toBeNull();
    expect(headingQuestion('Preface')).toBeNull();
    expect(headingQuestion('Cousin Ann Tells How Silk Is Made into Cloth')).toBeNull();
  });

  it('lower-cases everything but acronyms without a passage', () => {
    expect(headingQuestion('Renting a Costume')).toBe('Tell me about renting a costume');
  });
});
