import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  centsToAmount,
  centsToDecimalString,
  dbAmountToCents,
  MAX_AMOUNT_CENTS,
  parseAmountToCents,
} from '../../src/wallet/money.js';

describe('parseAmountToCents', () => {
  it('converts amounts with up to two decimals to integer cents', () => {
    assert.equal(parseAmountToCents(10), 1000);
    assert.equal(parseAmountToCents(0.1), 10);
    assert.equal(parseAmountToCents(2500.1), 250010);
    assert.equal(parseAmountToCents(999.99), 99999);
  });

  it('accepts the binary float sum of 0.1 and 0.2', () => {
    assert.equal(parseAmountToCents(0.1 + 0.2), 30);
  });

  it('rejects zero, negative and non-finite amounts', () => {
    for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => parseAmountToCents(value), /Amount/);
    }
  });

  it('rejects more than two decimal places', () => {
    assert.throws(() => parseAmountToCents(1.005), /two decimal/);
    assert.throws(() => parseAmountToCents(0.001), /two decimal/);
  });

  it('rejects amounts above the limit', () => {
    assert.throws(
      () => parseAmountToCents(MAX_AMOUNT_CENTS / 100 + 0.01),
      /too large/,
    );
  });
});

describe('cents conversion helpers', () => {
  it('formats cents as a two-decimal string without float arithmetic', () => {
    assert.equal(centsToDecimalString(30), '0.30');
    assert.equal(centsToDecimalString(250010), '2500.10');
    assert.equal(centsToDecimalString(-5), '-0.05');
  });

  it('round-trips database decimals through cents', () => {
    assert.equal(dbAmountToCents({ toString: () => '2500.10' }), 250010);
    assert.equal(dbAmountToCents('0.30'), 30);
    assert.equal(centsToAmount(30), 0.3);
  });
});
