import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as upstream from '@deepseek-ai/dsh-sdk-client'
import * as wire from '@deepseek-ai/dsh-sdk-protocol'
import * as spark from '../src/sdk/index.ts'

test('public SDK keeps every client and protocol export, including the original constructors', () => {
  for (const [key, value] of Object.entries(upstream)) assert.equal(Reflect.get(spark, key), value, key)
  for (const [key, value] of Object.entries(wire)) assert.equal(Reflect.get(spark.protocol, key), value, key)
  assert.equal(Object.getPrototypeOf(spark.SparkHarness), upstream.DeepSeekHarness)
})
