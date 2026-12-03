import { db } from '../config/db.js';
import { Alert, Vehicle, populate } from '../models/index.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const listAlerts = asyncHandler(async (req, res) => {
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit)) || 50));
  let query = Alert.ref.orderBy('createdAt', 'desc');
  if (req.query.isRead === 'true' || req.query.isRead === 'false') {
    query = query.where('isRead', '==', req.query.isRead === 'true');
  }
  const [rows, total] = await Promise.all([Alert.read(query.limit(limit)), Alert.count(query)]);
  const data = await populate(rows, [['vehicle', Vehicle, ['_id', 'registrationNo']]]);
  res.json({ success: true, data, meta: { total, limit } });
});

export const markRead = asyncHandler(async (req, res) => {
  const data = await Alert.update(req.params.id, { isRead: true });
  if (!data) throw new ApiError(404, 'Alert not found');
  res.json({ success: true, data });
});

export const markAllRead = asyncHandler(async (_req, res) => {
  const unread = await Alert.ref.where('isRead', '==', false).select().get();
  const writer = db.bulkWriter();
  const updatedAt = new Date();
  try {
    await Promise.all(unread.docs.map((doc) => writer.update(doc.ref, { isRead: true, updatedAt })));
  } finally {
    await writer.close();
  }
  res.json({ success: true, message: 'All alerts marked as read' });
});
