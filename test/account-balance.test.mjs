import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBalanceReader } from '../src/balance.js'

const NOW = Date.parse('2026-12-25T12:00:00+08:00')

function failedFetch() {
  return async () => {
    throw new Error('the API-key endpoint must not be called')
  }
}

test('a signed-in DSH account balance combines recharge and granted wallets in CNY', async () => {
  let keyReads = 0
  const reader = createBalanceReader({
    resolveKey: async () => {
      keyReads += 1
      return 'sk-test'
    },
    readAccountBalance: async () => ({
      status: 'ready',
      value: [
        { currency: 'CNY', balance: '90.10' },
        { currency: 'USD', balance: '2.00' },
      ],
      bonusWallets: [{ currency: 'CNY', balance: '8.63' }],
    }),
    fetchImpl: failedFetch(),
  })

  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'ok')
  assert.equal(reading.currency, 'CNY')
  assert.equal(reading.total, 98.73)
  assert.equal(reading.toppedUp, 90.1)
  assert.equal(reading.granted, 8.63)
  assert.equal(reading.available, true)
  assert.equal(reading.error, null)
  assert.equal(Number.isFinite(Date.parse(reading.fetchedAt)), true)
  assert.equal(keyReads, 0)
})

test('an account answer with only bonus credit is still a usable balance', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => ({
      status: 'ready',
      value: [],
      bonusWallets: [{ currency: 'CNY', balance: '0E-16' }],
    }),
    fetchImpl: failedFetch(),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'ok')
  assert.equal(reading.total, 0)
  assert.equal(reading.available, false)
})

test('an account with only USD wallets reports USD rather than guessing an exchange rate', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => ({
      status: 'ready',
      value: [{ currency: 'USD', balance: '5.00' }],
      bonusWallets: [],
    }),
    fetchImpl: failedFetch(),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'ok')
  assert.equal(reading.currency, 'USD')
  assert.equal(reading.total, 5)
  assert.equal(reading.toppedUp, 5)
  assert.equal(reading.granted, 0)
})

test('a signed-out account falls back to DEEPSEEK_API_KEY', async () => {
  let keyReads = 0
  let fetchCalls = 0
  const reader = createBalanceReader({
    resolveKey: async () => {
      keyReads += 1
      return 'sk-test'
    },
    readAccountBalance: async () => null,
    fetchImpl: async (url, init) => {
      fetchCalls += 1
      assert.equal(String(url), 'https://api.deepseek.com/user/balance')
      assert.equal(init.headers.authorization, 'Bearer sk-test')
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: '37.49', granted_balance: '5.77', topped_up_balance: '31.71' }],
      })
    },
  })

  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'ok')
  assert.equal(reading.total, 37.49)
  assert.equal(keyReads, 1)
  assert.equal(fetchCalls, 1)
})

test('a failed account query still falls back to an API key when one exists', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => 'sk-test',
    readAccountBalance: async () => ({ status: 'failed' }),
    fetchImpl: async () =>
      Response.json({
        is_available: true,
        balance_infos: [{ currency: 'CNY', total_balance: '12.00', granted_balance: '0', topped_up_balance: '12.00' }],
      }),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'ok')
  assert.equal(reading.total, 12)
})

test('a failed account query without an API key is an error, not a fake zero balance', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => ({ status: 'failed' }),
    fetchImpl: failedFetch(),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'error')
  assert.equal(reading.total, null)
  assert.equal(reading.error, 'The account balance request failed.')
})

test('an account reader that throws is contained and leaves total unknown', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => {
      throw new Error('raw account failure')
    },
    fetchImpl: failedFetch(),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'error')
  assert.equal(reading.total, null)
  assert.equal(reading.error.includes('raw account failure'), false)
})

test('neither account sign-in nor API key is reported as unconfigured', async () => {
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => null,
    fetchImpl: failedFetch(),
  })
  const reading = await reader.read({ force: true, now: NOW })
  assert.equal(reading.status, 'unconfigured')
  assert.equal(reading.total, null)
  assert.match(reading.error, /DeepSeek account/)
  assert.match(reading.error, /DEEPSEEK_API_KEY/)
})

test('account reads share the short cache until forced', async () => {
  let calls = 0
  const reader = createBalanceReader({
    resolveKey: async () => undefined,
    readAccountBalance: async () => {
      calls += 1
      return { status: 'ready', value: [{ currency: 'CNY', balance: '10.00' }], bonusWallets: [] }
    },
    fetchImpl: failedFetch(),
  })

  await reader.read({ now: NOW })
  await reader.read({ now: NOW + 1_000 })
  assert.equal(calls, 1)

  await reader.read({ force: true, now: NOW + 2_000 })
  assert.equal(calls, 2)
})
