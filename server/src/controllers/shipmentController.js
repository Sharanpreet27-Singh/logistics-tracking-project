import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { DuplicateValueError } from '../models/Collection.js';
import { Driver, Shipment, User, Vehicle } from '../models/index.js';
import { TRANSITIONS, TERMINAL, ACTIVE_SHIPMENT } from '../models/constants.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { makeTrackingId } from '../utils/trackingId.js';
import { roadDistanceKm, estimateMinutes } from '../utils/geo.js';
import { assignSchema, shipmentCreateSchema, statusSchema } from '../validators/schemas.js';
import { emit } from '../sockets/io.js';
import { createAlert } from '../services/alertService.js';

const HANDLING_MINUTES = 60;
const kg = (n) => `${Number(n).toLocaleString('en-IN')} kg`;

export const createShipment = asyncHandler(async (req, res) => {
  const body = shipmentCreateSchema.parse(req.body);
  if (body.pickup.address.toLowerCase() === body.delivery.address.toLowerCase()) {
    throw new ApiError(400, 'Pickup and delivery cities must be different');
  }
  if (!(await User.get(req.user.id))) throw new ApiError(401, 'Account not available');
  const distanceKm = roadDistanceKm(body.pickup, body.delivery);
  const values = {
    ...body,
    distanceKm,
    eta: new Date(Date.now() + (estimateMinutes(distanceKm) + HANDLING_MINUTES) * 60000),
    timeline: [{ status: 'Created', note: 'Shipment created', at: new Date() }],
    createdBy: req.user.id,
  };

  for (let attempt = 1; attempt <= 5; attempt++) {
    let shipment;
    try {
      shipment = await Shipment.create({ ...values, trackingId: makeTrackingId() });
    } catch (error) {
      if (!(error instanceof DuplicateValueError) || attempt === 5) throw error;
      continue;
    }
    emit('shipment:update', { shipmentId: shipment._id, status: shipment.status });
    return res.status(201).json({ success: true, data: shipment });
  }
});

async function booking(field, id, currentId, transaction) {
  const query = Shipment.ref.where(field, '==', id).where('status', 'in', ACTIVE_SHIPMENT).select('trackingId').limit(2);
  return (await Shipment.read(query, transaction)).find((item) => item._id !== currentId);
}

export const assignShipment = asyncHandler(async (req, res) => {
  const { vehicleId, driverId } = assignSchema.parse(req.body);
  const { shipment, releasedVehicle } = await db.runTransaction(async (transaction) => {
    const shipment = await Shipment.get(req.params.id, transaction);
    if (!shipment) throw new ApiError(404, 'Shipment not found');
    if (!['Created', 'Assigned'].includes(shipment.status)) throw new ApiError(400, `Cannot assign a ${shipment.status} shipment`);

    // Reading and writing the same vehicle and driver makes competing assignments conflict.
    const vehicle = await Vehicle.get(vehicleId, transaction);
    if (!vehicle) throw new ApiError(404, 'Vehicle not found');
    const driver = await Driver.get(driverId, transaction);
    if (!driver) throw new ApiError(404, 'Driver not found');
    if (vehicle.status === 'maintenance') throw new ApiError(400, `${vehicle.registrationNo} is under maintenance`);
    if (driver.status === 'off-duty') throw new ApiError(400, `${driver.name} is off duty`);
    if (vehicle.capacityKg < shipment.weightKg) {
      throw new ApiError(400, `${vehicle.registrationNo} can carry ${kg(vehicle.capacityKg)} but this shipment weighs ${kg(shipment.weightKg)}`);
    }

    const vehicleBusy = await booking('vehicle', vehicle._id, shipment._id, transaction);
    if (vehicleBusy) throw new ApiError(400, `${vehicle.registrationNo} is already booked on ${vehicleBusy.trackingId}`);
    const driverBusy = await booking('driver', driver._id, shipment._id, transaction);
    if (driverBusy) throw new ApiError(400, `${driver.name} is already driving ${driverBusy.trackingId}`);

    const previousVehicle = shipment.vehicle !== vehicle._id ? await Vehicle.get(shipment.vehicle, transaction) : null;
    const previousDriver = shipment.driver !== driver._id ? await Driver.get(shipment.driver, transaction) : null;
    if (previousVehicle) Vehicle.patch(transaction, previousVehicle, { status: 'idle', assignedDriver: null });
    if (previousDriver) Driver.patch(transaction, previousDriver, { status: 'available', assignedVehicle: null });

    const updated = Shipment.patch(transaction, shipment, {
      vehicle: vehicle._id,
      driver: driver._id,
      status: 'Assigned',
      timeline: [...shipment.timeline, { status: 'Assigned', note: `${vehicle.registrationNo} / ${driver.name}`, at: new Date() }],
    });
    const vehicleChanges = { assignedDriver: driver._id, status: 'booked' };
    if (env.demoMode) {
      vehicleChanges.speed = 0;
      vehicleChanges.location = { lat: shipment.pickup.lat, lng: shipment.pickup.lng };
    }
    return {
      shipment: {
        ...updated,
        vehicle: Vehicle.patch(transaction, vehicle, vehicleChanges),
        driver: Driver.patch(transaction, driver, { assignedVehicle: vehicle._id, status: 'on-trip' }),
      },
      releasedVehicle: previousVehicle?._id,
    };
  });

  if (releasedVehicle) emit('vehicle:status', { vehicleId: releasedVehicle, status: 'idle' });
  emit('shipment:update', { shipmentId: shipment._id, status: shipment.status });
  emit('vehicle:status', { vehicleId: shipment.vehicle._id, status: 'booked' });
  res.json({ success: true, data: shipment });
});

export const updateShipmentStatus = asyncHandler(async (req, res) => {
  const { status, note } = statusSchema.parse(req.body);
  const { shipment, alert } = await db.runTransaction(async (transaction) => {
    const shipment = await Shipment.get(req.params.id, transaction);
    if (!shipment) throw new ApiError(404, 'Shipment not found');
    if (!(TRANSITIONS[shipment.status] || []).includes(status)) {
      throw new ApiError(400, `Cannot change status from ${shipment.status} to ${status}`);
    }

    let vehicle = await Vehicle.get(shipment.vehicle, transaction);
    let driver = await Driver.get(shipment.driver, transaction);
    const at = new Date();
    const updated = Shipment.patch(transaction, shipment, {
      status,
      timeline: [...shipment.timeline, { status, ...(note !== undefined && { note }), at }],
      ...(status === 'Delivered' && { deliveredAt: at }),
    });

    if (status === 'In Transit' && vehicle) vehicle = Vehicle.patch(transaction, vehicle, { status: 'moving' });
    if (TERMINAL.includes(status)) {
      if (vehicle) {
        const changes = { status: 'idle', assignedDriver: null };
        if (env.demoMode) {
          changes.speed = 0;
          if (status === 'Delivered') changes.location = { lat: shipment.delivery.lat, lng: shipment.delivery.lng };
        }
        vehicle = Vehicle.patch(transaction, vehicle, changes);
      }
      if (driver) driver = Driver.patch(transaction, driver, { status: 'available', assignedVehicle: null });
    }
    const alert = status === 'Failed' ? await createAlert({
      type: 'delivery_failed',
      severity: 'critical',
      message: `Delivery ${shipment.trackingId} failed${note ? `: ${note}` : ''}`,
      vehicle: vehicle?._id,
      shipment: shipment._id,
    }, transaction) : null;
    return { shipment: { ...updated, vehicle, driver }, alert };
  });

  if (alert) emit('alert:new', alert);
  emit('shipment:update', { shipmentId: shipment._id, status, eta: shipment.eta });
  if (shipment.vehicle) emit('vehicle:status', { vehicleId: shipment.vehicle._id, status: shipment.vehicle.status });
  res.json({ success: true, data: shipment });
});
