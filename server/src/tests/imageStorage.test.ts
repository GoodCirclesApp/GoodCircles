import { describe, it, expect } from 'vitest';
import { sniffImage, isOwnedKey, publicPathForKey } from '../services/imageStorageService';

/**
 * These guard a security boundary, not just a feature. Product images are served
 * back from our OWN origin, so a file that is really HTML and gets served as HTML
 * would run as same-origin script. The only thing standing in the way is that the
 * type is decided by the file's leading bytes rather than by its name or its
 * declared Content-Type.
 */

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const png = () =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
const webp = () =>
  Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
const gif = () => Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)]);

describe('sniffImage — type comes from the bytes', () => {
  it('accepts JPEG, PNG, WebP and GIF', () => {
    expect(sniffImage(jpeg())).toEqual({ ext: 'jpg', contentType: 'image/jpeg' });
    expect(sniffImage(png())).toEqual({ ext: 'png', contentType: 'image/png' });
    expect(sniffImage(webp())).toEqual({ ext: 'webp', contentType: 'image/webp' });
    expect(sniffImage(gif())).toEqual({ ext: 'gif', contentType: 'image/gif' });
  });

  it('refuses HTML even though a browser might render it as a page', () => {
    expect(sniffImage(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
  });

  it('refuses SVG, which is an image but can carry script', () => {
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
  });

  it('refuses a PDF and a ZIP', () => {
    expect(sniffImage(Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(16)]))).toBeNull();
    expect(sniffImage(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(16)]))).toBeNull();
  });

  it('refuses a truncated file that only starts like an image', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8]))).toBeNull();
  });

  it('refuses an empty buffer', () => {
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('isOwnedKey — only keys this service could have produced', () => {
  const sha = 'a'.repeat(64);

  it('accepts a content-addressed key with an allowed extension', () => {
    expect(isOwnedKey(`products/${sha}.jpg`)).toBe(true);
    expect(isOwnedKey(`products/${sha}.webp`)).toBe(true);
  });

  it('rejects traversal attempts', () => {
    expect(isOwnedKey('products/../../etc/passwd')).toBe(false);
    expect(isOwnedKey(`products/${sha}.jpg/../../secret`)).toBe(false);
  });

  it('rejects a merchant-supplied filename', () => {
    expect(isOwnedKey('products/my-photo.jpg')).toBe(false);
  });

  it('rejects another prefix, an uppercase hash and a disallowed extension', () => {
    expect(isOwnedKey(`backups/${sha}.jpg`)).toBe(false);
    expect(isOwnedKey(`products/${'A'.repeat(64)}.jpg`)).toBe(false);
    expect(isOwnedKey(`products/${sha}.svg`)).toBe(false);
    expect(isOwnedKey(`products/${sha}.html`)).toBe(false);
  });
});

describe('publicPathForKey', () => {
  it('serves through our own API rather than a bucket URL', () => {
    const sha = 'b'.repeat(64);
    expect(publicPathForKey(`products/${sha}.png`)).toBe(`/api/images/products/${sha}.png`);
  });
});
