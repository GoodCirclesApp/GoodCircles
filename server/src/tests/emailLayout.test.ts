import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { wrap, button } from '../services/emailLayoutService';

describe('branded email shell', () => {
  it('keeps the white logo and button text on solid purple where gradients are ignored', () => {
    const html = wrap({ body: button('Go', 'https://app.goodcircles.org') });
    // Outlook on Windows drops background-image; what is left must not be white.
    expect(html.match(/<td[^>]*bgcolor="#7851A9"/g)).toHaveLength(2);
    expect(html).toContain('/logos/logo-white.png');
    expect(html).not.toContain('railway.app');
  });

  it('lets webmail on other sites display the logo', () => {
    const src = readFileSync('server.ts', 'utf8');
    expect(src).toMatch(/logos[\s\S]{0,120}'Cross-Origin-Resource-Policy', 'cross-origin'/);
  });
});
