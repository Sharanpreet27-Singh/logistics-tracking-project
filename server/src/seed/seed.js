import { connectDB, db } from '../config/db.js';
import { env } from '../config/env.js';
import { uniqueKeys } from '../models/Collection.js';
import { Alert, Driver, Shipment, User, Vehicle } from '../models/index.js';
import { hashPassword } from '../models/User.js';
import { roadDistanceKm, estimateMinutes } from '../utils/geo.js';
import { makeTrackingId } from '../utils/trackingId.js';
import { city } from './cities.js';

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms);
const after = (date, ms) => new Date(date.getTime() + ms);

if (!env.demoMode || !env.firestoreEmulatorHost || !env.firebaseProjectId.startsWith('demo-')) {
  throw new Error('Demo seeding requires DEMO_MODE=true and a demo-* project on the Firestore emulator.');
}

async function demoRecords() {
  // ---- Users ----
  const users = [
    { name: 'Aarav Admin', email: 'admin@fleet.com', passwordHash: await hashPassword('Admin@123'), role: 'admin' },
    { name: 'Meera Manager', email: 'manager@fleet.com', passwordHash: await hashPassword('Manager@123'), role: 'manager' },
    { name: 'Dev Dispatcher', email: 'dispatcher@fleet.com', passwordHash: await hashPassword('Dispatch@123'), role: 'dispatcher' },
  ];

  // ---- Vehicles ----
  const vehicleData = [
    ['HR38AB1001', 'Truck', 'Tata', 'Prima 4028', 28000],
    ['HR38AB1002', 'Truck', 'Ashok Leyland', '3118', 31000],
    ['HR55CD2003', 'Mini Truck', 'Mahindra', 'Bolero Pickup', 1700],
    ['DL1CE3004', 'Van', 'Maruti', 'Eeco Cargo', 600],
    ['HR26FG4005', 'Trailer', 'BharatBenz', '4228R', 40000],
    ['PB10HJ5006', 'Truck', 'Eicher', 'Pro 3019', 19000],
    ['HR38KL6007', 'Mini Truck', 'Tata', 'Intra V30', 1300],
    ['DL3MN7008', 'Van', 'Force', 'Traveller Cargo', 1200],
  ];
  const vehicles = vehicleData.map(([registrationNo, type, make, model, capacityKg], i) => Vehicle.build({
    registrationNo, type, make, model, capacityKg,
    fuelType: i === 3 ? 'CNG' : 'Diesel',
    nextServiceDate: after(new Date(), DAY * (15 + i * 9)),
    insuranceExpiry: after(new Date(), DAY * (i === 2 ? 12 : 120 + i * 20)),
    status: i === 7 ? 'maintenance' : 'idle',
    lastUpdated: new Date(),
  }));

  // ---- Drivers ----
  const driverData = [
    ['Rajesh Kumar', '9810000001', 4.8], ['Sukhdev Singh', '9810000002', 4.6], ['Amit Sharma', '9810000003', 4.2],
    ['Vikram Yadav', '9810000004', 4.5], ['Harpreet Gill', '9810000005', 4.9], ['Manoj Verma', '9810000006', 3.9],
    ['Imran Khan', '9810000007', 4.3],
  ];
  const drivers = driverData.map(([name, phone, rating], i) => Driver.build({
    name, phone, rating,
    email: `${name.split(' ')[0].toLowerCase()}@fleet.com`,
    licenseNo: `HR0620200${1000 + i}`,
    licenseExpiry: after(new Date(), DAY * (i === 5 ? 20 : 300 + i * 30)),
    status: i === 6 ? 'off-duty' : 'available',
  }));

  // ---- Shipments ----
  const customers = ['Sharma Traders', 'Bharat Foods', 'Kapoor Textiles', 'Gill Agro', 'Metro Retail', 'Jain Electronics', 'Verma Steel', 'Sunrise Pharma'];
  const pairs = [
    ['Panipat', 'Delhi'], ['Delhi', 'Jaipur'], ['Karnal', 'Chandigarh'], ['Ludhiana', 'Amritsar'], ['Gurugram', 'Agra'],
    ['Meerut', 'Panipat'], ['Chandigarh', 'Delhi'], ['Jaipur', 'Agra'], ['Amritsar', 'Karnal'], ['Delhi', 'Meerut'],
  ];
  // Weights that every vehicle except the vans can carry, so the demo assignments are realistic.
  const weights = [900, 1200, 450, 300, 15000, 1100, 600, 1500, 800, 250];

  /**
   * Builds a shipment whose dates make sense: created first, each timeline step after the previous
   * one, delivered last. `createdAt` drives the tracking ID date and the ETA.
   */
  function build(i, status, { createdAt, steps = ['Created'], vehicle, driver, deliveredAt, late = false, failNote } = {}) {
    const [a, b] = pairs[i % pairs.length];
    const pickup = city(a);
    const delivery = city(b);
    const distanceKm = roadDistanceKm(pickup, delivery);
    const transitMs = estimateMinutes(distanceKm) * MIN;
    const stepGap = [0, 10 * MIN, 40 * MIN, 50 * MIN]; // Created, Assigned, Picked Up, In Transit offsets
    const timeline = steps.map((st, k) => {
      const note = st === 'Created' ? 'Shipment created' : st === 'Assigned' && vehicle ? `${vehicle.registrationNo} / ${driver.name}` : st === 'Failed' ? failNote : undefined;
      const at = st === 'Delivered' ? deliveredAt : st === 'Failed' ? after(createdAt, stepGap[3] + transitMs * 0.7) : after(createdAt, stepGap[k] ?? stepGap[3]);
      return { status: st, ...(note !== undefined && { note }), at };
    });
    // Promised ETA: created + handling + transit. Late deliveries are seeded by delivering after it.
    let eta = after(createdAt, HOUR + transitMs);
    if (deliveredAt) eta = late ? new Date(deliveredAt.getTime() - 45 * MIN) : new Date(deliveredAt.getTime() + 60 * MIN);
    return {
      trackingId: makeTrackingId(createdAt),
      customerName: customers[i % customers.length],
      customerPhone: `98000000${10 + i}`,
      pickup, delivery, distanceKm,
      weightKg: weights[i % weights.length],
      status, eta, timeline, createdAt, updatedAt: timeline.at(-1).at,
      vehicle: vehicle?._id ?? null,
      driver: driver?._id ?? null,
      deliveredAt,
    };
  }

  const shipments = [];

  // 4 in transit, each with its own vehicle + driver, positioned part-way along the route
  for (let i = 0; i < 4; i++) {
    const v = vehicles[i];
    const d = drivers[i];
    const s = build(i, 'In Transit', { createdAt: ago(HOUR * (2 + i)), steps: ['Created', 'Assigned', 'Picked Up', 'In Transit'], vehicle: v, driver: d });
    const f = 0.2 + i * 0.12;
    v.location = { lat: s.pickup.lat + (s.delivery.lat - s.pickup.lat) * f, lng: s.pickup.lng + (s.delivery.lng - s.pickup.lng) * f };
    v.status = 'moving';
    v.speed = 55;
    v.assignedDriver = d._id;
    d.status = 'on-trip';
    d.assignedVehicle = v._id;
    shipments.push(s);
  }

  // 1 assigned, waiting for pickup: the vehicle is booked but not moving yet
  {
    const v = vehicles[4], d = drivers[4];
    const s = build(4, 'Assigned', { createdAt: ago(HOUR), steps: ['Created', 'Assigned'], vehicle: v, driver: d });
    v.location = { lat: s.pickup.lat, lng: s.pickup.lng };
    v.status = 'booked';
    v.assignedDriver = d._id;
    d.status = 'on-trip';
    d.assignedVehicle = v._id;
    shipments.push(s);
  }

  // 2 waiting for assignment, 1 failed yesterday
  shipments.push(build(5, 'Created', { createdAt: ago(40 * MIN) }), build(6, 'Created', { createdAt: ago(25 * MIN) }));
  shipments.push(build(7, 'Failed', {
    createdAt: ago(DAY + 3 * HOUR), steps: ['Created', 'Assigned', 'Picked Up', 'In Transit', 'Failed'],
    vehicle: vehicles[5], driver: drivers[5], failNote: 'Consignee unavailable',
  }));

  // 12 delivered over the last 7 days, including today (some late so the on-time rate is realistic)
  for (let i = 0; i < 12; i++) {
    const deliveredAt = ago(DAY * (i % 7) + HOUR * (1 + (i % 5) * 2));
    const distanceKm = roadDistanceKm(city(pairs[(i + 8) % pairs.length][0]), city(pairs[(i + 8) % pairs.length][1]));
    const createdAt = new Date(deliveredAt.getTime() - estimateMinutes(distanceKm) * MIN - 2 * HOUR);
    shipments.push(build(i + 8, 'Delivered', {
      createdAt, deliveredAt, late: i % 4 === 3,
      steps: ['Created', 'Assigned', 'Picked Up', 'In Transit', 'Delivered'],
      vehicle: vehicles[i % 7], driver: drivers[i % 6],
    }));
  }

  const alerts = [
    { type: 'speeding', severity: 'warning', message: 'HR38AB1002 is travelling at 92 km/h', vehicle: vehicles[1]._id },
    { type: 'document_expiry', severity: 'warning', message: 'Insurance for HR55CD2003 expires in 12 days', vehicle: vehicles[2]._id },
    { type: 'delivery_failed', severity: 'critical', message: 'Delivery failed: Consignee unavailable', vehicle: vehicles[5]._id },
  ];
  return [
    [User, users.map((user) => User.build(user))],
    [Vehicle, vehicles],
    [Driver, drivers],
    [Shipment, shipments.map((shipment) => Shipment.build(shipment))],
    [Alert, alerts.map((alert) => Alert.build(alert))],
  ];
}

try {
  await connectDB();
  const groups = await demoRecords();
  const replacementKeys = new Set();
  for (const [model, records] of groups) {
    if (!model.uniqueField) continue;
    for (const record of records) {
      const path = model.key(record[model.uniqueField]).path;
      if (replacementKeys.has(path)) throw new Error('Duplicate demo record. Retry the seed command.');
      replacementKeys.add(path);
    }
  }
  await db.runTransaction(async (transaction) => {
    const collections = [uniqueKeys, ...groups.map(([model]) => model.ref)];
    const snapshots = await Promise.all(collections.map((collection) => transaction.get(collection.select())));
    for (const snapshot of snapshots) {
      for (const doc of snapshot.docs) {
        if (!replacementKeys.has(doc.ref.path)) transaction.delete(doc.ref);
      }
    }
    for (const [model, records] of groups) {
      for (const record of records) model.write(transaction, record, 'set');
    }
  });
  const shipmentCount = groups.find(([model]) => model === Shipment)[1].length;
  console.log('Seeded: 3 users, 8 vehicles, 7 drivers, %d shipments, 3 alerts', shipmentCount);
  console.log('Login: admin@fleet.com / Admin@123');
} finally {
  await db.terminate();
}
