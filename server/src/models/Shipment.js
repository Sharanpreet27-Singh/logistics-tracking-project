import { Collection } from './Collection.js';

export const Shipment = new Collection('shipments', () => ({
  customerPhone: null, weightKg: 0, status: 'Created', vehicle: null, driver: null, distanceKm: 0,
  eta: null, deliveredAt: null, timeline: [], createdBy: null,
}), 'trackingId');
