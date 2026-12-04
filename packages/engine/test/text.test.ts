import { describe, expect, it } from 'vitest';
import { resolveFollowUp } from '../src/followup';
import { buildSynonymMap, expandTerms, parseOwnerSynonyms } from '../src/synonyms';
import { canonical, clip, cleanDisplay, contentWords, normalizeQuestion, rephrase, sentenceSpans, splitSentences, termFrequencies, textHash, words } from '../src/text';

describe('normalizeQuestion', () => {
  it('lower-cases, unifies quotes and dashes, and drops punctuation', () => {
    expect(normalizeQuestion('What’s the PRICE—of a Silk Dupatta?!')).toBe("what's the price of a silk dupatta");
    expect(normalizeQuestion('  Store   hours?? ')).toBe('store hours');
  });

  it('treats the same question typed differently as one question', () => {
    expect(normalizeQuestion('How do I remove WAX?')).toBe(normalizeQuestion('how do i remove wax'));
  });
});

describe('rephrase', () => {
  it('rewords "get X out of Y" so the search reads it as removal', () => {
    expect(rephrase('how do i get candle wax out of a costume')).toBe('how do i remove candle wax from a costume');
    expect(rephrase('how can i take a wine stain off a silk saree')).toBe('how can i remove a wine stain from a silk saree');
    expect(rephrase('how do i get rid of moths')).toBe('how do i remove moths');
    expect(rephrase('how do i get candle wax out')).toBe('how do i remove candle wax');
  });

  it('leaves other questions alone', () => {
    expect(rephrase('how do i get a fitting')).toBe('how do i get a fitting');
    expect(rephrase('what time do you get out of the shop')).toBe('what time do you get out of the shop');
    expect(rephrase('price of a silk dupatta')).toBe('price of a silk dupatta');
  });
});

describe('words and contentWords', () => {
  it('drops stop words but keeps the words that carry meaning', () => {
    expect(contentWords('How do I wash a silk saree?')).toEqual(['wash', 'silk', 'saree']);
    expect(words("Mrs. Aria's hand-made gown")).toEqual(['mrs', "aria's", 'hand-made', 'gown']);
  });
});

describe('sentenceSpans', () => {
  it('splits sentences but not abbreviations or initials', () => {
    expect(splitSentences('Mrs. Aria wrote it in 1906. Then J. S. Bach played. Is it true? Yes!')).toEqual([
      'Mrs. Aria wrote it in 1906.',
      'Then J. S. Bach played.',
      'Is it true?',
      'Yes!',
    ]);
  });

  it('treats a blank line as a boundary and returns offsets into the original text', () => {
    const text = 'Heading\n\nFirst sentence here. Second one.';
    const spans = sentenceSpans(text);
    expect(spans.map(([a, b]) => text.slice(a, b))).toEqual(['Heading', 'First sentence here.', 'Second one.']);
  });
});

describe('cleanDisplay', () => {
  it('removes Gutenberg emphasis marks and illustration notes, and tidies spaces', () => {
    expect(cleanDisplay('An _italic_ word [Illustration: a hat] and  spaces \nnext')).toBe('An italic word and spaces\nnext');
  });
});

describe('hashing and helpers', () => {
  it('hashes text the same way regardless of whitespace', () => {
    expect(textHash('a  silk\n gown').equals(textHash('a silk gown'))).toBe(true);
    expect(textHash('a silk gown').equals(textHash('a silk gowns'))).toBe(false);
    expect(canonical('  a \t b ')).toBe('a b');
  });

  it('counts vocabulary terms for spelling correction', () => {
    const t = termFrequencies("The silk, the SILK and the tailor's silk.");
    expect(t.get('silk')).toBe(3);
    expect(t.get('tailor')).toBe(1);
  });

  it('clips at a word boundary with an ellipsis', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('a long sentence about velvet', 15)).toBe('a long sentence…');
  });
});

describe('synonyms', () => {
  it('parses the owner’s groups from lines with ~ , or =', () => {
    expect(parseOwnerSynonyms('Lehenga ~ ghagra, chaniya\nsaree = sari\nx\n')).toEqual([
      ['lehenga', 'ghagra', 'chaniya'],
      ['saree', 'sari'],
    ]);
  });

  it('expands query words with their equivalents, built-in and owner-defined', () => {
    const map = buildSynonymMap(parseOwnerSynonyms('lehenga ~ ghagra'));
    const ex = expandTerms(['lehenga', 'price'], map);
    expect(ex.get('lehenga')).toEqual(['ghagra']);
    expect(ex.get('price')).toEqual(expect.arrayContaining(['cost']));
  });

  it('does not add a word that is already in the query', () => {
    const map = buildSynonymMap([['saree', 'sari']]);
    expect(expandTerms(['saree', 'sari'], map).size).toBe(0);
  });
});

describe('resolveFollowUp', () => {
  it('"What about silk?" borrows the previous question’s terms and category', () => {
    expect(resolveFollowUp('What about silk?', { question: 'How do I wash cotton?', categoryId: 'care' })).toEqual({
      merged: 'How do I wash silk',
      basedOn: 'How do I wash cotton?',
      categoryId: 'care',
    });
  });

  it('leaves a full new question alone', () => {
    expect(resolveFollowUp('How should velvet be stored for a long tour?', { question: 'How do I wash cotton?' })).toBeNull();
  });

  it('does nothing without a previous question', () => {
    expect(resolveFollowUp('What about silk?', null)).toBeNull();
  });

  it('treats a short complete question as a new question, and a fragment or pronoun as a follow-up', () => {
    const prev = { question: 'How should I store a velvet costume?' };
    expect(resolveFollowUp('What is zari?', prev)).toBeNull();
    expect(resolveFollowUp('Do you sell buttons?', prev)).toBeNull();
    expect(resolveFollowUp('And silk?', prev)?.merged).toBe('How should I store a silk costume');
    expect(resolveFollowUp('silk?', prev)?.merged).toBe('How should I store a silk costume');
    expect(resolveFollowUp('Is it washable?', prev)?.basedOn).toBe(prev.question);
  });

  it('swaps a new subject into the earlier question, a new fabric for the fabric only, and keeps the subject for a new aspect', () => {
    const rent = { question: 'How much is the bridal lehenga rent?' };
    expect(resolveFollowUp('And the sherwani?', rent)?.merged).toBe('How much is the sherwani rent');
    expect(resolveFollowUp('What about cotton?', { question: 'Price of a silk dupatta' })?.merged).toBe('Price of a cotton dupatta');
    expect(resolveFollowUp('and from silk?', { question: 'How do I remove rust stains from linen?' })?.merged).toBe('How do I remove rust stains from silk');
    expect(resolveFollowUp('What about washing it?', { question: 'How should I store a velvet costume?' })?.merged).toBe('washing velvet');
    expect(resolveFollowUp('How much is it to rent?', { question: 'Tell me about the Tudor doublet' })?.merged).toBe('much rent tudor doublet');
  });
});
