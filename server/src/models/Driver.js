import { Collection } from './Collection.js';

export const Driver = new Collection('drivers', {
  email: null, licenseExpiry: null, status: 'available', rating: 4, assignedVehicle: null,
}, 'licenseNo');
