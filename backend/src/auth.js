import jwt from 'jsonwebtoken';
import { Hotel } from './models.js';
import { config } from './config.js';

export const JWT_SECRET = config.jwtSecret;
export const JWT_EXPIRES_IN = config.jwtExpiresIn;

export function signToken(hotel) {
  return jwt.sign(
    {
      sub: hotel._id.toString(),
      email: hotel.email,
      hotel_name: hotel.hotel_name,
      account_type: accountType(hotel),
      role: hotel.role || accountType(hotel),
    },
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

export function accountType(hotel) {
  if (!hotel) return 'hotel';
  if (hotel.account_type === 'auditor' || hotel.role === 'auditor' || hotel.role === 'admin') return 'auditor';
  return 'hotel';
}

export function isAuditor(hotel) {
  if (!hotel) return false;
  if (hotel.role === 'admin') return true;
  // Separation rule: a hotel account can never become an auditor just
  // because its email appears in AUDITOR_EMAILS. The allowlist only
  // supports legacy accounts already marked as auditor accounts.
  if (accountType(hotel) !== 'auditor') return false;
  if (hotel.role === 'auditor') return true;
  return config.auditorEmails.includes(String(hotel.email || '').toLowerCase());
}

export function isHotelAccount(hotel) {
  return Boolean(hotel) && accountType(hotel) === 'hotel';
}

// Use after requireAuth. Only separate auditor accounts may review claims
// or issue/revoke credentials.
export function requireAuditor(req, res, next) {
  if (!isAuditor(req.hotel)) {
    return res.status(403).json({ error: 'Auditor access required. Sign in with a separate auditor account.' });
  }
  next();
}

export function requireHotelAccount(req, res, next) {
  if (!isHotelAccount(req.hotel)) {
    return res.status(403).json({ error: 'Hotel account required. Auditor accounts cannot upload hotel evidence.' });
  }
  next();
}

export function sanitizeHotel(hotel) {
  const obj = hotel.toObject ? hotel.toObject() : { ...hotel };
  delete obj.password_hash;
  delete obj.__v;
  obj.account_type = accountType(hotel);
  obj.role = obj.role || obj.account_type;
  obj.is_auditor = isAuditor(hotel);
  return obj;
}
