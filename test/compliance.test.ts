import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isDnc, DNC_TAG } from '../src/compliance.js';

describe('isDnc', () => {
  it('is true when the DNC tag is present', () => {
    assert.equal(isDnc(['stage:lead', DNC_TAG]), true);
  });
  it('is false when DNC tag is absent', () => {
    assert.equal(isDnc(['stage:lead']), false);
  });
  it('handles undefined / empty input', () => {
    assert.equal(isDnc(undefined), false);
    assert.equal(isDnc([]), false);
  });
  it('locks the DNC tag value to "compliance:dnc"', () => {
    assert.equal(DNC_TAG, 'compliance:dnc');
  });
});
