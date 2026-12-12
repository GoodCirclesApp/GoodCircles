import { Router, Request, Response } from 'express';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, authorizeRole, AuthRequest } from '../middleware/authMiddleware';
import {
  putProductImage,
  getProductImage,
  publicPathForKey,
  isOwnedKey,
  MAX_IMAGE_BYTES,
} from '../services/imageStorageService';
import { logger } from '../utils/logger';

const router = Router();

/**
 * Product images: upload (merchants only) and serve (public).
 *
 * Serving is public and unauthenticated on purpose -- these are photographs of
 * things for sale in a public marketplace. Uploading is not: it costs storage and
 * writes to our bucket, so it requires a signed-in MERCHANT.
 */

// Uploads are small and infrequent; this stops a signed-in merchant from filling
// the bucket in a loop, deliberately or by a runaway client.
const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many image uploads. Try again in a little while.' },
});

/**
 * POST /api/images/products
 * Body: the raw image bytes, with an image/* Content-Type.
 *
 * Raw rather than multipart so no form-parsing dependency is needed. The declared
 * Content-Type only gets the request to this handler; the stored type is decided
 * by the file's own magic bytes.
 */
router.post(
  '/products',
  authenticateToken,
  authorizeRole(['MERCHANT']),
  uploadLimiter,
  express.raw({ type: 'image/*', limit: MAX_IMAGE_BYTES }),
  async (req: AuthRequest, res: Response) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf)) {
        return res.status(400).json({
          error: 'Send the image bytes as the request body with an image/* Content-Type.',
        });
      }
      const { key, deduped } = await putProductImage(buf);
      res.status(201).json({ url: publicPathForKey(key), key, deduped });
    } catch (err: any) {
      const status = err.statusCode ?? 500;
      if (status >= 500) logger.error('image upload failed', { error: err.message });
      res.status(status).json({ error: err.message });
    }
  }
);

/**
 * GET /api/images/products/:name
 * Public. Streams the object back with immutable caching, since keys are
 * content-addressed and therefore never change meaning.
 */
router.get('/products/:name', async (req: Request, res: Response) => {
  const key = `products/${req.params.name}`;
  // Reject anything that is not shaped like a key we produced, before touching
  // the bucket. Keys are a sha256 plus a known extension, so this also rules out
  // traversal and probing.
  if (!isOwnedKey(key)) {
    return res.status(404).json({ error: 'Not found' });
  }
  try {
    const obj = await getProductImage(key);
    if (!obj) return res.status(404).json({ error: 'Not found' });

    res.setHeader('Content-Type', obj.contentType);
    // Never let a browser second-guess the type on user-uploaded content served
    // from our own origin.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    if (obj.contentLength != null) res.setHeader('Content-Length', String(obj.contentLength));
    obj.body.pipe(res);
  } catch (err: any) {
    const status = err.statusCode ?? 500;
    if (status >= 500) logger.error('image serve failed', { key, error: err.message });
    res.status(status).json({ error: err.message });
  }
});

export default router;
