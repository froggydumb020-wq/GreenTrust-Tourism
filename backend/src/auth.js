import jwt from 'jsonwebtoken';
import { Hotel } from './models.js';
import { config } from './config.js';

export const JWT_SECRET = config.jwtSecret;
export const JWT_EXPIRES_IN = config.jwtExpiresIn;

export function signToken(hotel) {
  return jwt.sign(
    { sub: hotel._id.toString(), email: hotel.email, hotel_name: hotel.hotel_name },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN },
  );
}

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    const payload = jwt.verify(token, JWT_SECRET);
    const hotel = await Hotel.findById(payload.sub);
    if (!hotel) return res.status(401).json({ error: 'Account not found' });
    req.hotel = hotel;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Session expired' });
    if (err.name === 'JsonWebTokenError') return res.status(401).json({ error: 'Invalid token' });
    return res.status(401).json({ error: 'Authentication failed' });
  }
}

export function isAuditor(hotel) {
  if (!hotel) return false;
  if (hotel.role === 'auditor' || hotel.role === 'admin') return true;
  return config.auditorEmails.includes(String(hotel.email || '').toLowerCase());
}

// Use after requireAuth. Auditor/admin role or AUDITOR_EMAILS allowlist.
export function requireAuditor(req, res, next) {
  if (!isAuditor(req.hotel)) {
    return res.status(403).json({ error: 'Auditor access required. Set role=auditor in the database or add your email to AUDITOR_EMAILS.' });
  }
  next();
}

export function sanitizeHotel(hotel) {
  const obj = hotel.toObject ? hotel.toObject() : { ...hotel };
  delete obj.password_hash;
  delete obj.__v;
  return obj;
}
