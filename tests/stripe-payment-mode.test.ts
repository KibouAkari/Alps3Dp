import assert from "node:assert/strict";
import test from "node:test";

import {
  stripeProviderFromCheckoutSessionId,
  stripeProviderFromSecretKey,
} from "../src/lib/stripe-payment-mode";

test("maps Stripe secret keys to their payment environment", () => {
  assert.equal(stripeProviderFromSecretKey("sk_live_example"), "stripe");
  assert.equal(stripeProviderFromSecretKey(" sk_test_example "), "stripe-test");
  assert.equal(stripeProviderFromSecretKey("pk_live_example"), null);
  assert.equal(stripeProviderFromSecretKey(undefined), null);
});

test("maps Checkout Session IDs to their payment environment", () => {
  assert.equal(stripeProviderFromCheckoutSessionId("cs_live_example"), "stripe");
  assert.equal(stripeProviderFromCheckoutSessionId("cs_test_example"), "stripe-test");
  assert.equal(stripeProviderFromCheckoutSessionId(null), null);
});
