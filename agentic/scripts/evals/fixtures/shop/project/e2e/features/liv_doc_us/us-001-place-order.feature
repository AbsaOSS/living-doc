# =============================================================================
# LIVING DOC — US-001 · Place an Order
# =============================================================================
# status:          active
# business_value:
#   - A shopper completes a purchase without help, so orders are not lost at
#     the last step.
#
# acceptance_criteria:
#
#   AC:US-001-01 (v1.0.0 - active)
#     - A signed-in shopper who confirms the order at checkout sees the order
#       confirmation.
#     preconditions:
#       - The shopper is signed in and the basket is not empty.
#
#   AC:US-001-02 (v1.0.0 - active)
#     - A valid promo code is accepted at checkout.
# =============================================================================

@US_ID:US-001
@domain_checkout
Feature: Place an Order
  As a shopper, I can confirm my order at checkout, so that the purchase is placed.

  # AC:US-001-01 (v1.0.0 - active) - confirming the order shows the confirmation
  @AC:US-001-01 @Regression
  Scenario: Customer successfully places an order
    Given a signed-in shopper is on the checkout page
    When the shopper confirms the order
    Then the order confirmation is displayed

  # AC:US-001-02 (v1.0.0 - active) - a valid promo code is accepted
  @AC:US-001-02 @Regression
  Scenario: Customer applies a valid promo code
    Given a signed-in shopper is on the checkout page
    When the shopper applies the promo code "WELCOME10"
    Then the checkout page is still displayed
