import assert from 'node:assert/strict'
import test from 'node:test'
import { localReviewAssetBase } from '../scripts/flow/ordinary-review-base.mjs'

test('ordinary review builds retain the deployment pathname on the local asset server', () => {
  assert.equal(localReviewAssetBase('https://production.example/app/v1/'), '/app/v1/')
  assert.equal(localReviewAssetBase('//assets.example/app/'), '/app/')
  assert.equal(localReviewAssetBase('http://127.0.0.1:5023'), '/')
  for (const base of [undefined, '', '.', './', '/', '/app/']) assert.equal(localReviewAssetBase(base), base)
})
