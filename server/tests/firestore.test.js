import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { io } from 'socket.io-client';

test('Firestore persists an authenticated shipment, its GPS updates, and its reports', {
  skip: process.env.FIRESTORE_INTEGRATION_TEST !== '1',
  timeout: 90000,
}, async (t) => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_PROJECT_ID?.startsWith('demo-'),
    'Integration tests require an isolated demo-* Firestore emulator project.');
  const { db } = await import('../src/config/db.js');
  const { Alert, Driver, Shipment, User, Vehicle } = await import('../src/models/index.js');
  const { default: app } = await import('../src/app.js');
  const { initSockets } = await import('../src/sockets/tracking.js');
  const suffix = randomBytes(5).toString('hex');
  const email = `verify-${suffix}@example.com`;
  const password = randomBytes(16).toString('hex');
  const shipments = [];
  let vehicle, driver, client;
  const server = createServer(app);
  const sockets = initSockets(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    client?.disconnect();
    await sockets.close();
    try {
      if (vehicle) {
        for (const alert of await Alert.read(Alert.ref.where('vehicle', '==', vehicle._id))) await Alert.remove(alert._id);
      }
      for (const id of shipments) await Shipment.remove(id);
      if (driver) await Driver.remove(driver._id);
      if (vehicle) await Vehicle.remove(vehicle._id);
      const user = await User.findUnique(email);
      if (user) await User.remove(user._id);
    } finally {
      await db.terminate();
    }
  });

  execFileSync(process.execPath, ['src/admin/createAdmin.js'], {
    env: { ...process.env, ADMIN_NAME: 'Test admin', ADMIN_EMAIL: email, ADMIN_PASSWORD: password },
  });

  const base = `http://127.0.0.1:${server.address().port}`;
  let token;
  async function request(route, { method = 'GET', body, status = 200 } = {}) {
    const result = await fetch(`${base}/api/v1${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(40000),
    });
    const payload = await result.json();
    if (status) assert.equal(result.status, status, `${method} ${route}: ${payload.message || ''}`);
    return { ...payload, status: result.status };
  }

  const { data: login } = await request('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(login.user.role, 'admin');
  token = login.accessToken;
  ({ data: vehicle } = await request('/vehicles', { method: 'POST', body: { registrationNo: `TEST-${suffix}`, type: 'Truck', capacityKg: 2000 }, status: 201 }));
  assert.equal(vehicle.location, null);
  const firestore = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${process.env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
  const [directRead, directWrite] = await Promise.all([
    fetch(`${firestore}/users/${login.user.id}`, { signal: AbortSignal.timeout(5000) }),
    fetch(`${firestore}/vehicles/${vehicle._id}?updateMask.fieldPaths=status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { status: { stringValue: 'maintenance' } } }),
      signal: AbortSignal.timeout(5000),
    }),
  ]);
  await Promise.all([directRead.body.cancel(), directWrite.body.cancel()]);
  assert.equal(directRead.status, 403, 'Direct clients cannot read stored users');
  assert.equal(directWrite.status, 403, 'Direct clients cannot modify fleet vehicles');

  await request('/vehicles', {
    method: 'POST', body: { registrationNo: vehicle.registrationNo.toLowerCase(), type: 'Truck', capacityKg: 2000 }, status: 409,
  });
  ({ data: driver } = await request('/drivers', { method: 'POST', body: { name: 'Test Driver', phone: '9800000000', licenseNo: suffix }, status: 201 }));
  const filtered = await request(`/vehicles?search=${suffix.toUpperCase()}&status=idle,booked`);
  assert.equal(filtered.meta.total, 1);
  assert.equal(filtered.data[0]._id, vehicle._id);
  assert.equal((await request('/vehicles?search=%25')).meta.total, 0);

  const details = {
    customerName: 'Test Customer', weightKg: 50,
    pickup: { address: 'Test Pickup', lat: 30.1, lng: 76.1 },
    delivery: { address: 'Test Destination', lat: 31.1, lng: 77.1 },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data } = await request('/shipments', { method: 'POST', body: details, status: 201 });
    shipments.push(data._id);
  }

  const assignments = await Promise.all(shipments.map((id) => request(`/shipments/${id}/assign`, {
    method: 'PATCH', body: { vehicleId: vehicle._id, driverId: driver._id }, status: null,
  })));
  assert.deepEqual(assignments.map((item) => item.status).sort(), [200, 400]);
  const assigned = assignments.find((item) => item.status === 200).data;
  assert.equal(assigned.vehicle._id, vehicle._id);
  assert.equal(assigned.vehicle.location, null);
  assert.deepEqual(assigned.timeline.map((entry) => entry.status), ['Created', 'Assigned']);

  const advance = (status) => request(`/shipments/${assigned._id}/status`, { method: 'PATCH', body: { status } });
  await advance('Picked Up');
  await advance('In Transit');
  const tracking = `/track/${assigned.trackingId}`;
  assert.equal((await request(tracking)).data.vehicleLocation, null);
  const dashboard = (await request('/dashboard/stats')).data;
  assert.equal(dashboard.recent.find((item) => item._id === assigned._id).driver._id, driver._id);

  client = io(base, { auth: { token }, reconnection: false, transports: ['websocket'] });
  await once(client, 'connect', { signal: AbortSignal.timeout(5000) });
  const point = { lat: 30.65, lng: 76.79 };
  const event = once(client, 'vehicle:location', { signal: AbortSignal.timeout(5000) });
  client.emit('vehicle:location', { vehicleId: vehicle._id, ...point, speed: 87, heading: 45 });
  await event;
  assert.deepEqual((await request(tracking)).data.vehicleLocation, point);
  const alert = (await request('/alerts')).data.find((item) => item.vehicle?._id === vehicle._id);
  assert.equal(alert.type, 'speeding');
  const repeated = once(client, 'vehicle:location', { signal: AbortSignal.timeout(5000) });
  client.emit('vehicle:location', { vehicleId: vehicle._id, ...point, speed: 89, heading: 45 });
  await repeated;
  assert.equal((await request('/alerts')).data.filter((item) => item.vehicle?._id === vehicle._id).length, 1);
  assert.equal((await request(`/alerts/${alert._id}/read`, { method: 'PATCH' })).data.isRead, true);

  const completed = (await advance('Delivered')).data;
  assert.deepEqual(completed.vehicle.location, point);
  const report = (await request('/reports/vehicles')).data.find((item) => item.id === vehicle._id);
  assert.equal(report.delivered, 1);
  assert.ok((await request('/reports/deliveries')).data.length);
  assert.equal((await request(tracking)).data.vehicleLocation, null);
  await request(`/drivers/${driver._id}`, { method: 'DELETE' });
  assert.equal((await request(`/shipments/${assigned._id}`)).data.driver, null);
});
