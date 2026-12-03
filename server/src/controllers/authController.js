import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { User, verifyPassword } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { loginSchema } from '../validators/schemas.js';

const publicUser = (u) => ({ id: u._id, name: u.name, email: u.email, role: u.role });

function signTokens(user) {
  const accessToken = jwt.sign({ role: user.role, name: user.name }, env.accessSecret, {
    subject: user._id,
    expiresIn: env.accessExpires,
  });
  const refreshToken = jwt.sign({}, env.refreshSecret, { subject: user._id, expiresIn: env.refreshExpires });
  return { accessToken, refreshToken };
}

export const login = asyncHandler(async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await User.findUnique(email);
  if (!user || !user.isActive || !(await verifyPassword(password, user.passwordHash))) {
    throw new ApiError(401, 'Incorrect email or password');
  }
  if (!(await User.update(user._id, { lastLogin: new Date() }))) throw new ApiError(401, 'Account not available');
  res.json({ success: true, data: { user: publicUser(user), ...signTokens(user) } });
});

export const refresh = asyncHandler(async (req, res) => {
  const token = req.body?.refreshToken;
  if (!token) throw new ApiError(400, 'refreshToken is required');
  let payload;
  try {
    payload = jwt.verify(token, env.refreshSecret);
  } catch {
    throw new ApiError(401, 'Refresh token is invalid or expired');
  }
  const user = await User.get(payload.sub);
  if (!user || !user.isActive) throw new ApiError(401, 'Account not available');
  res.json({ success: true, data: signTokens(user) });
});

export const me = asyncHandler(async (req, res) => {
  const user = await User.get(req.user.id);
  if (!user) throw new ApiError(404, 'User not found');
  res.json({ success: true, data: publicUser(user) });
});

// Tokens are stateless; the client discards them. A token deny-list can be added here (see roadmap).
export const logout = (_req, res) => res.json({ success: true, message: 'Logged out' });
