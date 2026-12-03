import { env } from '../config/env.js';
import { Collection } from './Collection.js';

export const Vehicle = new Collection('vehicles', () => ({
  make: null, model: null, fuelType: 'Diesel', status: 'idle', assignedDriver: null,
  location: env.demoMode ? { lat: 28.6139, lng: 77.209 } : null,
  speed: 0, heading: 0, lastUpdated: null, nextServiceDate: null, insuranceExpiry: null,
}), 'registrationNo');
