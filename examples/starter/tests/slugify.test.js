import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from '../src/slugify.js'

test('lowercases', () => {
  assert.equal(slugify('Hello World'), 'hello-world')
})

test('collapses runs of dashes and spaces', () => {
  assert.equal(slugify('a  --  b'), 'a-b')
})

test('drops punctuation at the ends', () => {
  assert.equal(slugify('  Hello, World!  '), 'hello-world')
})

test('keeps digits', () => {
  assert.equal(slugify('Top 10 Tips'), 'top-10-tips')
})
