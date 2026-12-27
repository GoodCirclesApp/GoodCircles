import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Signup form guards.
 *
 * Merchant registration was impossible in production: the Confirm Password
 * field rendered only when `role !== 'MERCHANT'`, while handleSubmit ran
 * `password !== confirmPassword` FOR merchants. So confirmPassword was always
 * the empty string, every merchant signup failed with "Passwords do not
 * match", and the field being complained about was not on the screen.
 *
 * Confirmed live on app.goodcircles.org before the fix. Six days from launch,
 * on the one flow the whole launch depends on.
 *
 * These are source-level assertions rather than rendering tests because the bug
 * was a mismatch between a render condition and a validation condition -- two
 * lines four hundred apart, each correct on its own. That is exactly the shape
 * a reading of either half alone will keep missing.
 */

const SIGNUP = readFileSync(
  join(__dirname, '../../../components/SignupFlow.tsx'), 'utf-8',
);

describe('every role that is asked to confirm a password is shown the field', () => {
  it('does not gate Confirm Password behind a role', () => {
    // The precise shape of the bug: a role check wrapped around the field.
    expect(SIGNUP).not.toMatch(/role\s*!==\s*'MERCHANT'\s*&&[\s\S]{0,120}Confirm Password/);
    expect(SIGNUP).not.toMatch(/role\s*===\s*'[A-Z]+'\s*&&[\s\S]{0,120}Confirm Password/);
  });

  it('still renders the field', () => {
    expect(SIGNUP).toMatch(/label="Confirm Password"/);
  });

  it('keeps the match check that the field exists to satisfy', () => {
    expect(SIGNUP).toMatch(/password\s*!==\s*confirmPassword/);
  });

  it('leaves no role branch able to validate a field it never rendered', () => {
    // Generalised: if a future role hides the field again, the check below the
    // render would resume failing silently for that role alone.
    const hidesConfirm = /\{\s*role\s*[!=]==?\s*'[A-Z]+'\s*&&[\s\S]{0,200}?confirmPassword/.test(SIGNUP);
    expect(hidesConfirm).toBe(false);
  });
});

describe('the consent control says what is being consented to', () => {
  it('names the checkbox explicitly', () => {
    // Its label wraps two <button> links, and interactive descendants are
    // dropped from a label's accessible-name computation -- the control
    // announced "I confirm I am 16 or older and agree to the and ."
    expect(SIGNUP).toMatch(/aria-label="I confirm I am 16 or older and agree to the Terms of Service and the Privacy Policy"/);
  });
});

describe('words a person looking for them would search for', () => {
  const AUTH = readFileSync(join(__dirname, '../../../components/AuthSystem.tsx'), 'utf-8');

  it('calls the password a password on the login screen', () => {
    // "Secure Key" and "Forgot Key?" are the two places someone who cannot get
    // in has to guess that "key" means "password".
    expect(AUTH).not.toMatch(/Secure Key/);
    expect(AUTH).not.toMatch(/Forgot Key\?/);
    expect(AUTH).toMatch(/Forgot your password\?/);
  });
});
