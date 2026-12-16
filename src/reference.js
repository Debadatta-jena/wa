// Short, unguessable booking references the customer can quote on a call
// ("GS-T1TE"). Shared by the web-chat booking path and the WhatsApp bot.
import crypto from 'node:crypto';

const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O/1/I

const initialsOf = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .map((word) => word[0] || '')
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'WA';

export function newBookingReference(business) {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (const byte of bytes) code += REF_ALPHABET[byte % REF_ALPHABET.length];
  return `${initialsOf(business?.name)}-${code}`;
}
