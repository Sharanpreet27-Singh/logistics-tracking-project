import { connectDB, db } from './db.js';

try {
  await connectDB();
  console.log('FleetTrack Firestore is reachable. Collections are created on first write.');
} finally {
  await db.terminate();
}
