import { Router } from 'express';
import * as c from '../controllers/inventoryController';

/** For a merchant's own inventory system. Connection key only; no session reaches here. */
const router = Router();
router.use(c.requireKey);
router.get('/stock', c.linkStock);
router.post('/stock', c.linkSetStock);
router.get('/sales', c.linkSales);
export default router;
