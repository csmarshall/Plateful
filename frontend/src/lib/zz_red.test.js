import test from 'node:test'
import assert from 'node:assert/strict'

test('deliberately red', () => assert.fail('checking that CI turns red'))
