// Input validation for the admin API. Hand-rolled to keep the dependency tree small.
import { isValidTimeZone } from './time.js';

/**
 * @param {any} input
 * @param {{ requireServices?: boolean, partial?: boolean }} options
 * @returns {{ errors: string[], value: object }}
 */
export function validateBusinessInput(input = {}, options = {}) {
  const { requireServices = true, partial = false, strictPhoneNumberId = false } = options;
  const errors = [];
  const value = {};
  const has = (key) => input[key] !== undefined && input[key] !== null;

  if (!partial || has('name')) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) errors.push('name is required');
    else if (name.length > 120) errors.push('name must be 120 characters or fewer');
    else value.name = name;
  }

  if (!partial || has('phone_number_id')) {
    const phoneNumberId = String(input.phone_number_id ?? '').trim();
    if (!phoneNumberId) errors.push('phone_number_id is required');
    // A real Meta channel uses the numeric Phone Number ID from the Meta app;
    // internal placeholder ids (demo, b_<hex>) are only for the admin/seed path.
    else if (strictPhoneNumberId && !/^\d{5,32}$/.test(phoneNumberId))
      errors.push('phone_number_id must be the numeric Meta Phone Number ID (digits only)');
    else if (!/^[A-Za-z0-9_-]{1,64}$/.test(phoneNumberId))
      errors.push('phone_number_id may only contain letters, digits, "_" and "-"');
    else value.phone_number_id = phoneNumberId;
  }

  if (!partial || has('wa_token')) {
    if (input.wa_token === null || input.wa_token === '') value.wa_token = null;
    else if (has('wa_token')) {
      const token = String(input.wa_token).trim();
      if (token.length > 2048) errors.push('wa_token is too long');
      else value.wa_token = token || null;
    }
  }

  // Per-tenant Meta app secret (used to verify that tenant's webhook signatures).
  if (has('app_secret')) {
    if (input.app_secret === null || input.app_secret === '') value.app_secret = null;
    else {
      const secret = String(input.app_secret).trim();
      if (secret.length > 512) errors.push('app_secret is too long');
      else value.app_secret = secret || null;
    }
  }

  // Per-tenant webhook verify token. When unset the platform VERIFY_TOKEN is used.
  if (has('webhook_verify_token')) {
    if (input.webhook_verify_token === null || input.webhook_verify_token === '') {
      value.webhook_verify_token = null;
    } else {
      const token = String(input.webhook_verify_token).trim();
      if (token.length > 256) errors.push('webhook_verify_token is too long');
      else if (!/^[\x21-\x7e]+$/.test(token)) errors.push('webhook_verify_token must contain printable ASCII without spaces');
      else value.webhook_verify_token = token;
    }
  }

  if (!partial || has('info')) {
    const info = typeof input.info === 'string' ? input.info.trim() : '';
    if (info.length > 5000) errors.push('info must be 5000 characters or fewer');
    else value.info = info;
  }

  if (!partial || has('services')) {
    if (input.services === undefined || input.services === null) {
      if (requireServices) errors.push('at least one service is required');
      else value.services = [];
    } else if (!Array.isArray(input.services)) {
      errors.push('services must be an array');
    } else if (!input.services.length) {
      if (requireServices) errors.push('at least one service is required');
      else value.services = [];
    } else {
      const services = [];
      input.services.forEach((svc, i) => {
        if (!svc || typeof svc !== 'object') return errors.push(`services[${i}] must be an object`);
        const name = typeof svc.name === 'string' ? svc.name.trim() : '';
        if (!name) return errors.push(`services[${i}].name is required`);
        if (name.length > 80) errors.push(`services[${i}].name must be 80 characters or fewer`);

        const minutes = Number(svc.minutes ?? 30);
        if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480)
          errors.push(`services[${i}].minutes must be an integer between 5 and 480`);

        const aliases = Array.isArray(svc.aliases)
          ? svc.aliases.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim().slice(0, 40)).slice(0, 10)
          : [];

        const buffer = Number(svc.buffer_minutes ?? 0);
        if (!Number.isInteger(buffer) || buffer < 0 || buffer > 120)
          errors.push(`services[${i}].buffer_minutes must be an integer between 0 and 120`);

        const price = svc.price_cents === undefined || svc.price_cents === null ? undefined : Number(svc.price_cents);
        if (price !== undefined && (!Number.isInteger(price) || price < 0))
          errors.push(`services[${i}].price_cents must be a non-negative integer`);

        const resourceIds = Array.isArray(svc.resource_ids)
          ? [...new Set(svc.resource_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
          : [];
        if (svc.resource_ids !== undefined && !Array.isArray(svc.resource_ids))
          errors.push(`services[${i}].resource_ids must be an array of resource ids`);

        services.push({
          name,
          minutes: Math.round(minutes),
          ...(buffer ? { buffer_minutes: buffer } : {}),
          ...(price !== undefined ? { price_cents: price } : {}),
          ...(resourceIds.length ? { resource_ids: resourceIds } : {}),
          ...(aliases.length ? { aliases } : {}),
        });
      });
      value.services = services;
    }
  }

  const integer = (key, fallback, min, max) => {
    if (!partial && !has(key)) return fallback;
    if (!has(key)) return undefined;
    const n = Number(input[key]);
    if (!Number.isInteger(n) || n < min || n > max) {
      errors.push(`${key} must be an integer between ${min} and ${max}`);
      return fallback;
    }
    return n;
  };

  const openHour = integer('open_hour', 9, 0, 23);
  const closeHour = integer('close_hour', 18, 1, 24);
  if (openHour !== undefined) value.open_hour = openHour;
  if (closeHour !== undefined) value.close_hour = closeHour;
  if (openHour !== undefined && closeHour !== undefined && closeHour <= openHour)
    errors.push('close_hour must be after open_hour');

  const slotMinutes = integer('slot_minutes', 30, 5, 240);
  if (slotMinutes !== undefined) value.slot_minutes = slotMinutes;

  if (!partial || has('days')) {
    const raw = input.days === undefined ? '1,2,3,4,5,6' : input.days;
    const list = Array.isArray(raw) ? raw : String(raw).split(',');
    const days = [...new Set(list.map((d) => Number(String(d).trim())).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
      (a, b) => a - b,
    );
    if (!days.length) errors.push('days must contain at least one weekday (0 = Sunday .. 6 = Saturday)');
    else value.days = days.join(',');
  }

  if (!partial || has('model')) {
    const model = input.model === null || input.model === undefined ? null : String(input.model).trim().slice(0, 100);
    value.model = model || null;
  }

  if (!partial || has('timezone')) {
    const tz = input.timezone === null || input.timezone === undefined || input.timezone === '' ? null : String(input.timezone).trim();
    if (tz && !isValidTimeZone(tz)) errors.push('timezone must be a valid IANA zone such as Asia/Kolkata');
    else if (tz && tz.length > 64) errors.push('timezone is too long');
    else value.timezone = tz;
  }

  if (!partial || has('currency')) {
    const raw =
      input.currency === null || input.currency === undefined || input.currency === ''
        ? 'USD'
        : String(input.currency).trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(raw)) errors.push('currency must be a 3-letter ISO code such as USD');
    else value.currency = raw;
  }

  if (!partial || has('wa_waba_id')) {
    if (!has('wa_waba_id') || input.wa_waba_id === '') value.wa_waba_id = null;
    else {
      const waba = String(input.wa_waba_id).trim();
      if (!/^\d{5,32}$/.test(waba)) errors.push('wa_waba_id must be numeric');
      else value.wa_waba_id = waba;
    }
  }

  if (!partial || has('reminder_template_name')) {
    if (!has('reminder_template_name') || input.reminder_template_name === '')
      value.reminder_template_name = null;
    else {
      const name = String(input.reminder_template_name).trim();
      if (!/^[A-Za-z0-9_]{1,512}$/.test(name))
        errors.push('reminder_template_name may only contain letters, digits and underscores');
      else value.reminder_template_name = name;
    }
  }

  if (!partial || has('reminder_template_lang')) {
    const lang = has('reminder_template_lang') ? String(input.reminder_template_lang).trim() : 'en_US';
    if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(lang)) errors.push('reminder_template_lang must look like "en" or "en_US"');
    else value.reminder_template_lang = lang;
  }

  return { errors, value };
}
