import test from 'node:test';import assert from 'node:assert/strict';
import {km} from '../src/geo.js';
test('distance zero',()=>assert.equal(km(18.5,73.8,18.5,73.8),0));
test('distance increases',()=>assert.ok(km(18.5,73.8,18.6,73.8)>0));
