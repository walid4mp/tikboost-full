/**
 * E-mail address hygiene (TIKBOZ v1.6).
 *
 * Root cause of the reset/verification e-mails that never arrived (production logs, 2026-12-06):
 *   Brevo answered HTTP 400 {"code":"invalid_parameter","message":"email is not valid in to"}.
 * express-validator's isEmail() accepts Unicode in the local part and in the domain, and phones typing in
 * Arabic easily insert invisible direction marks (U+200E/U+200F/U+061C…) or Arabic-Indic digits (٠١٢…).
 * Such an address passes our validation but every e-mail provider rejects it.
 *
 * New input is therefore cleaned (invisible marks removed, Arabic/Persian digits -> ASCII) and must be plain
 * ASCII before an account is created or an e-mail is sent.
 */
const crypto = require('crypto');

// Zero-width and bidi formatting characters, soft hyphen, BOM, Mongolian vowel separator, Arabic letter mark.
const INVISIBLE_RE = /[­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

function stripInvisible(value) {
  return String(value == null ? '' : value).replace(INVISIBLE_RE, '');
}

function mapDigits(value) {
  return String(value)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))   // Arabic-Indic
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0));  // Extended Arabic-Indic (Persian/Urdu)
}

/** Sanitiser for NEW input (sign-up, forgot/reset, login, change e-mail). */
function cleanEmailInput(value) {
  let s = String(value == null ? '' : value);
  try { s = s.normalize('NFKC'); } catch (_) { /* keep as is */ }
  s = mapDigits(stripInvisible(s));
  return s.replace(/\s+/g, '').trim();
}

const LOCAL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** True when an address is plain ASCII and syntactically deliverable by mainstream providers (Brevo, Gmail…). */
function isDeliverableAddress(value) {
  const s = String(value == null ? '' : value);
  if (!s || s.length > 254 || /[^\x21-\x7E]/.test(s)) return false;
  const at = s.lastIndexOf('@');
  if (at <= 0 || at !== s.indexOf('@')) return false;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (local.length > 64 || !LOCAL_RE.test(local)) return false;
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((l) => !LABEL_RE.test(l))) return false;
  const tld = labels[labels.length - 1];
  return /^[A-Za-z]{2,63}$/.test(tld) || /^xn--[A-Za-z0-9-]{2,59}$/.test(tld);
}

/**
 * Where can an e-mail for this STORED address really go?
 *  - the address itself when it is deliverable;
 *  - the same address without invisible marks (they were never part of the mailbox name: safe);
 *  - otherwise null. Digits are NOT translated for stored addresses: "ali١٢٣@…" could belong to a different
 *    mailbox than "ali123@…", so a reset code is never sent to a guessed address. An admin fixes the address.
 */
function deliverableRecipient(stored) {
  const s = String(stored == null ? '' : stored).trim();
  if (isDeliverableAddress(s)) return { to: s, cleaned: false };
  const stripped = stripInvisible(s);
  if (stripped !== s && isDeliverableAddress(stripped)) return { to: stripped, cleaned: true };
  return { to: null, cleaned: false };
}

/** "walid.b@gmail.com" -> "wa***@g***.com" (for logs and admin screens). */
function maskEmail(value) {
  const s = stripInvisible(value).trim();
  const at = s.lastIndexOf('@');
  if (at < 1) return s ? `${s.slice(0, 1)}***` : '';
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local.slice(0, Math.min(2, local.length))}***@${host.slice(0, 1)}***${tld}`;
}

function hashEmail(value) {
  return crypto.createHash('sha256').update(String(value == null ? '' : value).trim().toLowerCase()).digest('hex');
}

/** Why an address is rejected, for a precise user-facing message. */
function addressProblem(value) {
  const s = String(value == null ? '' : value);
  if (/[^\x00-\x7F]/.test(s)) return 'NON_ASCII';
  return isDeliverableAddress(s) ? null : 'INVALID_FORMAT';
}

/**
 * The canonical form express-validator's normalizeEmail() produced at registration time for the RAW input
 * (used to find accounts created before v1.6 whose stored address still contains marks/Unicode digits).
 */
function legacyCanonical(raw) {
  const s = String(raw == null ? '' : raw).trim();
  try {
    // eslint-disable-next-line global-require
    const normalizeEmail = require('validator/lib/normalizeEmail');
    const out = normalizeEmail(s);
    return out || s.toLowerCase();
  } catch (_) {
    return s.toLowerCase();
  }
}

/**
 * Finds the account for an e-mail typed by a user: first the cleaned canonical form, then (for accounts
 * registered before v1.6) the exact form the old validator stored for the raw input.
 */
async function findUserByEmail(client, email, raw) {
  const primary = String(email == null ? '' : email).trim().toLowerCase();
  const tried = new Set();
  const tryOne = async (cand) => {
    if (!cand || tried.has(cand)) return null;
    tried.add(cand);
    return client.user.findUnique({ where: { email: cand } });
  };
  const found = await tryOne(primary);
  if (found || raw == null) return found;
  return (await tryOne(legacyCanonical(raw))) || (await tryOne(String(raw).trim().toLowerCase()));
}

module.exports = {
  findUserByEmail,
  INVISIBLE_RE,
  stripInvisible,
  cleanEmailInput,
  isDeliverableAddress,
  deliverableRecipient,
  maskEmail,
  hashEmail,
  addressProblem,
  legacyCanonical,
};
