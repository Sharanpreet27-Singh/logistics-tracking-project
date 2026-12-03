import { Firestore } from '@google-cloud/firestore';
import { env } from './env.js';

export const db = new Firestore({
  projectId: env.firebaseProjectId || undefined,
  ignoreUndefinedProperties: true,
  // The emulator uses an insecure local channel and does not need metadata-based credentials.
  ...(env.firestoreEmulatorHost && { universeDomain: 'googleapis.com' }),
});

export async function connectDB() {
  if (!env.firebaseProjectId) throw new Error('Set FIREBASE_PROJECT_ID in server/.env.');
  if (env.nodeEnv === 'production' && env.firestoreEmulatorHost) {
    throw new Error('Unset FIRESTORE_EMULATOR_HOST in production.');
  }
  if (env.firebaseProjectId.startsWith('demo-') && !env.firestoreEmulatorHost) {
    throw new Error('Start the local Firestore emulator and set FIRESTORE_EMULATOR_HOST for demo projects.');
  }
  await db.collection('users').limit(1).select().get();
  console.log(`Firestore connected: ${env.firebaseProjectId}${env.firestoreEmulatorHost ? ' (emulator)' : ''}`);
}
