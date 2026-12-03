import { Shipment, Vehicle, populate, shipmentFleet } from '../models/index.js';
import { ACTIVE_SHIPMENT } from '../models/constants.js';
import { asyncHandler } from '../utils/asyncHandler.js';

function countByStatus(rows) {
  const counts = {};
  for (const { status } of rows) counts[status] = (counts[status] || 0) + 1;
  return counts;
}

/**
 * Days are bucketed in the fleet's local time zone (REPORT_TZ, default: the server's zone),
 * not UTC, so a delivery at 04:25 IST counts for that calendar day.
 */
export const REPORT_TZ = process.env.REPORT_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: REPORT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
export const dayKey = (d) => dayFormat.format(new Date(d)); // "YYYY-MM-DD"
/** Keys for the last n calendar days, ending today. */
export const lastDayKeys = (n) => Array.from({ length: n }, (_, i) => dayKey(Date.now() - (n - 1 - i) * 86400000));

export const stats = asyncHandler(async (_req, res) => {
  const [vehicles, shipments, recent] = await Promise.all([
    Vehicle.read(Vehicle.ref.select('status')),
    Shipment.read(Shipment.ref.select('status', 'vehicle', 'deliveredAt', 'eta')),
    Shipment.read(Shipment.ref.orderBy('createdAt', 'desc').limit(6)),
  ]);

  const vehicleByStatus = countByStatus(vehicles);
  const shipmentByStatus = countByStatus(shipments);
  const vehicleIds = new Set(vehicles.map((vehicle) => vehicle._id));
  const activeVehicles = new Set(shipments.filter((shipment) =>
    ACTIVE_SHIPMENT.includes(shipment.status) && vehicleIds.has(shipment.vehicle)
  ).map((shipment) => shipment.vehicle));
  const delivered = shipments.filter((shipment) => shipment.status === 'Delivered' && shipment.deliveredAt);

  const perDay = Object.fromEntries(lastDayKeys(7).map((k) => [k, 0]));
  let onTime = 0;
  for (const s of delivered) {
    const k = dayKey(s.deliveredAt);
    if (k in perDay) perDay[k] += 1;
    if (!s.eta || s.deliveredAt <= s.eta) onTime += 1;
  }

  res.json({
    success: true,
    data: {
      vehicles: { total: vehicles.length, byStatus: vehicleByStatus },
      shipments: { total: shipments.length, byStatus: shipmentByStatus },
      deliveriesPerDay: Object.entries(perDay).map(([date, count]) => ({ date, count })),
      onTimeRate: delivered.length ? Math.round((onTime / delivered.length) * 100) : null,
      utilization: vehicles.length ? Math.round((activeVehicles.size / vehicles.length) * 100) : 0,
      timeZone: REPORT_TZ,
      recent: await populate(recent, shipmentFleet),
    },
  });
});
