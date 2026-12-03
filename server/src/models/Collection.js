import { createHash, randomUUID } from 'node:crypto';
import { Timestamp } from '@google-cloud/firestore';
import { db } from '../config/db.js';

export const uniqueKeys = db.collection('_uniqueKeys');
export const normalizeText = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export class DuplicateValueError extends Error {
  constructor(field, value) {
    super(`${field} "${value}" is already in use`);
    this.field = field;
    this.value = value;
  }
}

function decode(value) {
  if (value instanceof Timestamp) return value.toDate();
  if (Array.isArray(value)) return value.map(decode);
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]));
  }
  return value;
}

const fromSnapshot = (snapshot) => snapshot.exists ? { ...decode(snapshot.data()), _id: snapshot.id } : null;
const present = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

export class Collection {
  constructor(name, defaults, uniqueField) {
    this.ref = db.collection(name);
    this.defaults = defaults;
    this.uniqueField = uniqueField;
    this.references = [];
  }

  build(values) {
    const now = new Date();
    const defaults = typeof this.defaults === 'function' ? this.defaults() : this.defaults;
    return { _id: randomUUID(), ...defaults, createdAt: now, updatedAt: values.createdAt ?? now, ...present(values) };
  }

  key(value) {
    const normalized = normalizeText(value).trimEnd();
    const digest = createHash('sha256').update(normalized).digest('hex');
    return uniqueKeys.doc(`${this.ref.id}-${digest}`);
  }

  async get(id, transaction) {
    if (typeof id !== 'string' || !id || id === '.' || id === '..' || /^__.*__$/.test(id) || id.includes('/') || Buffer.byteLength(id) > 1500) return null;
    const ref = this.ref.doc(id);
    return fromSnapshot(await (transaction ? transaction.get(ref) : ref.get()));
  }

  async getMany(ids) {
    if (!ids.length) return new Map();
    const snapshots = await db.getAll(...ids.map((id) => this.ref.doc(id)));
    return new Map(snapshots.map((doc) => [doc.id, fromSnapshot(doc)]));
  }

  async read(query = this.ref, transaction) {
    const snapshot = await (transaction ? transaction.get(query) : query.get());
    return snapshot.docs.map(fromSnapshot);
  }

  async count(query = this.ref) {
    return (await query.count().get()).data().count;
  }

  async findUnique(value) {
    return db.runTransaction(async (transaction) => {
      const key = await transaction.get(this.key(value));
      return key.exists ? this.get(key.get('id'), transaction) : null;
    }, { readOnly: true });
  }

  write(writer, record, method = 'create') {
    const { _id, ...fields } = record;
    writer[method](this.ref.doc(_id), fields);
    if (this.uniqueField) writer[method](this.key(record[this.uniqueField]), { id: _id });
    return record;
  }

  async create(values) {
    const record = this.build(values);
    return db.runTransaction(async (transaction) => {
      if (this.uniqueField) await this.checkUnique(transaction, record[this.uniqueField]);
      return this.write(transaction, record);
    });
  }

  async importRecord(values) {
    const record = this.build(values);
    return db.runTransaction(async (transaction) => {
      const existing = await this.get(record._id, transaction);
      if (existing) return false;
      if (this.uniqueField) await this.checkUnique(transaction, record[this.uniqueField]);
      this.write(transaction, record);
      return true;
    });
  }

  async checkUnique(transaction, value) {
    if ((await transaction.get(this.key(value))).exists) throw new DuplicateValueError(this.uniqueField, value);
  }

  patch(writer, record, changes) {
    const fields = present(changes);
    if (!Object.keys(fields).length) return record;
    fields.updatedAt = new Date();
    writer.update(this.ref.doc(record._id), fields);
    return { ...record, ...fields };
  }

  async update(id, changes) {
    return db.runTransaction(async (transaction) => {
      const record = await this.get(id, transaction);
      if (!record) return null;
      const field = this.uniqueField;
      if (field && changes[field] !== undefined) {
        const oldKey = this.key(record[field]);
        const nextKey = this.key(changes[field]);
        if (!nextKey.isEqual(oldKey)) {
          await this.checkUnique(transaction, changes[field]);
          transaction.create(nextKey, { id });
          transaction.delete(oldKey);
        }
      }
      return this.patch(transaction, record, changes);
    });
  }

  async remove(id) {
    return db.runTransaction(async (transaction) => {
      const record = await this.get(id, transaction);
      if (!record) return false;
      const references = await Promise.all(this.references.map(async ([model, field]) => ({
        field,
        docs: (await transaction.get(model.ref.where(field, '==', id).select())).docs,
      })));
      for (const { field, docs } of references) {
        for (const doc of docs) transaction.update(doc.ref, { [field]: null });
      }
      if (this.uniqueField) transaction.delete(this.key(record[this.uniqueField]));
      transaction.delete(this.ref.doc(id));
      return true;
    });
  }
}
