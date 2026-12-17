import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('market filters classify namespaced instruments by their final symbol', () => {
  const window = {};
  vm.runInNewContext(readFileSync(new URL('../market-filters.js', import.meta.url), 'utf8'), {window});
  const filters = window.MarketFilters.prototype;
  const gold = filters.classify('HYPERLIQUID.XYZ.GOLDUSDCP');
  assert.equal(gold.exchange, 'HYPERLIQUID');
  assert.equal(gold.family, 'GOLD');
  assert.equal(filters.classify('HYPERLIQUID.ETHUSDCP').family, 'ETH');
  assert.equal(filters.classify('HYPERLIQUID.XYZ.ANTUSDCP').family, 'Other');
});
