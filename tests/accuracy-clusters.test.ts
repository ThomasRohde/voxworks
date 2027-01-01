import { test } from 'node:test'
import assert from 'node:assert/strict'
import {clusterPrompts} from './accuracy/multilingual.ts'

const units=[
  {id:'a',locale:'lt',words:2,before:1,after:0},
  {id:'a',locale:'en',words:2,before:0,after:1},
  {id:'b',locale:'lt',words:2,before:0,after:1},
  {id:'b',locale:'en',words:2,before:1,after:0}
]
test('prompt blocks keep related languages and releases together in every sample',()=>{
  const results=clusterPrompts(units,500,482)
  assert.equal(results.clusters,2)
  assert.equal(results.multiple,2)
  assert.deepEqual(results.points.ci95,[0,0])
  assert.deepEqual(results.relativeReduction.ci95,[0,0])
  assert.equal(results.points.valid,500)
  assert.deepEqual(clusterPrompts([...units].reverse(),500,482),results)
  assert.throws(()=>clusterPrompts([...units,units[0]],200,1),/Repeated/)
})
test('macro changes, pooled changes and the unit of resampling are distinct',()=>{
  const results=clusterPrompts([
    {id:'a',locale:'da',words:4,before:2,after:1},
    {id:'a',locale:'en',words:16,before:3,after:4}
  ],400,123)
  assert.equal(results.point.pooled,0)
  assert.equal(results.point.points,-9.375)
  assert.equal(results.points.ci95,null)
  const limited=clusterPrompts([units[0],units[3]],300,35)
  assert(limited.excludedMissingLocale>0)
  assert.equal(limited.points.valid+limited.excludedMissingLocale,300)
  assert(limited.points.valid>0)
})
