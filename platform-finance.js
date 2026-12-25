'use strict';

const RUB_ATOMIC_PER_KOPECK = 10n ** 16n;

function parseRubKopeks(value) {
  const raw = String(value ?? '').trim();
  const match = raw.match(/^(0|[1-9]\d{0,11})(?:\.(\d{1,2}))?$/);
  if (!match) throw new TypeError('Сумма должна быть положительным числом RUB с точностью до копеек.');
  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] || '').padEnd(2, '0') || '0');
  return whole * 100n + fraction;
}

function formatKopeks(value) {
  const amount = BigInt(value);
  const whole = amount / 100n;
  const fraction = (amount % 100n).toString().padStart(2, '0');
  return `${whole}.${fraction}`;
}

function calculateCommissionSplit(grossRub, commissionBps = 300) {
  if (!Number.isInteger(commissionBps) || commissionBps < 0 || commissionBps > 10000) {
    throw new TypeError('Ставка комиссии должна быть целым числом от 0 до 10000 basis points.');
  }
  const grossKopeks = parseRubKopeks(grossRub);
  if (grossKopeks <= 0n) throw new TypeError('Сумма сделки должна быть больше нуля.');
  const commissionKopeks = (grossKopeks * BigInt(commissionBps) + 5000n) / 10000n;
  const sellerNetKopeks = grossKopeks - commissionKopeks;
  return Object.freeze({
    grossRub: formatKopeks(grossKopeks),
    commissionRub: formatKopeks(commissionKopeks),
    sellerNetRub: formatKopeks(sellerNetKopeks),
    grossAtomic: (grossKopeks * RUB_ATOMIC_PER_KOPECK).toString(),
    commissionAtomic: (commissionKopeks * RUB_ATOMIC_PER_KOPECK).toString(),
    sellerNetAtomic: (sellerNetKopeks * RUB_ATOMIC_PER_KOPECK).toString(),
    commissionBps
  });
}

module.exports = { calculateCommissionSplit, parseRubKopeks, formatKopeks };
