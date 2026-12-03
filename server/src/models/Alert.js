import { Collection } from './Collection.js';

export const Alert = new Collection('alerts', {
  severity: 'warning', vehicle: null, shipment: null, isRead: false,
});
