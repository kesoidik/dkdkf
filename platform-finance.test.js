'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateCommissionSplit, parseRubKopeks, formatKopeks } = require('./platform-finance');

test('calculates 3 percent commission and seller payout exactly', () => {
  const split = calculateCommissionSplit('1000.00');
  assert.equal(split.grossRub, '1000.00');
  assert.equal(split.commissionRub, '30.00');
  assert.equal(split.sellerNetRub, '970.00');
  assert.equal(BigInt(split.commissionAtomic) + BigInt(split.sellerNetAtomic), BigInt(split.grossAtomic));
});

test('rounds commission to the nearest kopeck', () => {
  const split = calculateCommissionSplit('1.01');
  assert.equal(split.commissionRub, '0.03');
  assert.equal(split.sellerNetRub, '0.98');
});

test('zero commission rate is supported for explicit exemptions', () => {
  const split = calculateCommissionSplit('25.50', 0);
  assert.equal(split.commissionRub, '0.00');
  assert.equal(split.sellerNetRub, '25.50');
});

test('rejects invalid precision and unsafe rates', () => {
  assert.throws(() => calculateCommissionSplit('1.001'), /точностью до копеек/);
  assert.throws(() => calculateCommissionSplit('0.00'), /больше нуля/);
  assert.throws(() => calculateCommissionSplit('10', 10001), /от 0 до 10000/);
});

test('formats integer kopecks without floating-point arithmetic', () => {
  assert.equal(parseRubKopeks('123.4'), 12340n);
  assert.equal(formatKopeks(12340n), '123.40');
});
