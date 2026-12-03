import { User } from './User.js';
import { Vehicle } from './Vehicle.js';
import { Driver } from './Driver.js';
import { Shipment } from './Shipment.js';
import { Alert } from './Alert.js';

Vehicle.references.push([Driver, 'assignedVehicle'], [Shipment, 'vehicle'], [Alert, 'vehicle']);
Driver.references.push([Vehicle, 'assignedDriver'], [Shipment, 'driver']);
Shipment.references.push([Alert, 'shipment']);
User.references.push([Shipment, 'createdBy']);

export { User, Vehicle, Driver, Shipment, Alert };

export async function populate(rows, links) {
  const resolved = await Promise.all(links.map(async ([field, model, fields]) => {
    const ids = [...new Set(rows.map((row) => row[field]).filter(Boolean))];
    const records = await model.getMany(ids);
    return [field, records, fields];
  }));

  return rows.map((row) => {
    const values = { ...row };
    for (const [field, records, fields] of resolved) {
      const linked = records.get(row[field]) || null;
      values[field] = linked && fields ? Object.fromEntries(fields.map((key) => [key, linked[key]])) : linked;
    }
    return values;
  });
}

export const shipmentFleet = [['vehicle', Vehicle], ['driver', Driver]];
