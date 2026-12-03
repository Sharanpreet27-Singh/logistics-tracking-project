import { Alert } from '../models/Alert.js';

/** Queue the alert in the caller's transaction. The caller emits it after commit. */
export async function createAlert({ type, severity = 'warning', message, vehicle, shipment, dedupeMinutes = 0 }, transaction) {
  if (dedupeMinutes && vehicle) {
    const since = new Date(Date.now() - dedupeMinutes * 60000);
    const recent = Alert.ref.where('vehicle', '==', vehicle).where('type', '==', type).where('createdAt', '>=', since);
    if (!(await transaction.get(recent.limit(1).select())).empty) return null;
  }
  return Alert.write(transaction, Alert.build({ type, severity, message, vehicle, shipment }));
}
