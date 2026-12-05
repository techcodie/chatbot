import { describe, expect, it } from 'vitest';
import { publicBase } from '../src/lib/public-url';

describe('the public address for link previews', () => {
  it('takes PUBLIC_URL, keeping only its origin', () => {
    expect(publicBase('https://chat.example.com').href).toBe('https://chat.example.com/');
    expect(publicBase(' https://chat.example.com/ ').href).toBe('https://chat.example.com/');
    expect(new URL('/b/costume-atelier/opengraph-image', publicBase('https://chat.example.com')).href).toBe('https://chat.example.com/b/costume-atelier/opengraph-image');
  });

  it('falls back to this computer when PUBLIC_URL is empty or not a web address', () => {
    expect(publicBase(undefined, undefined).href).toBe('http://localhost:4800/');
    expect(publicBase('', '4672').href).toBe('http://localhost:4672/');
    expect(publicBase('chat.example.com', undefined).href).toBe('http://localhost:4800/');
    expect(publicBase('javascript:alert(1)', undefined).href).toBe('http://localhost:4800/');
  });
});
