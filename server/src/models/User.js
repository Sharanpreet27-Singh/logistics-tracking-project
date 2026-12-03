import bcrypt from 'bcryptjs';
import { Collection } from './Collection.js';

export const User = new Collection('users', {
  role: 'dispatcher', isActive: true, lastLogin: null,
}, 'email');

export const hashPassword = (password) => bcrypt.hash(password, 12);
export const verifyPassword = (password, hash) => bcrypt.compare(password, hash);
