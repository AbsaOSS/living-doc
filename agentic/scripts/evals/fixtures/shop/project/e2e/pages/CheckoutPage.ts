/* =============================================================================
 * LIVING DOC — FEAT-004 · Checkout
 * =============================================================================
 * surface_type:          UI
 * route:                 /checkout
 * owners:                Shop Team
 * purpose:               The screen where a shopper applies a promo code and confirms the order.
 * user_stories:          US-001
 * functionalities:       none
 * external_dependencies: shop-api
 * page-object:           CheckoutPage.ts
 * ============================================================================= */

import type { Locator, Page } from '@playwright/test';

export class CheckoutPage {
  static readonly CHECKOUT = 'checkout-page';
  static readonly PROMO_CODE = 'promo-code';
  static readonly APPLY_PROMO = 'apply-promo';
  static readonly CONFIRM_ORDER = 'confirm-order-button';
  static readonly ORDER_CONFIRMATION = 'order-confirmation';

  readonly promoCode: Locator;
  readonly confirmButton: Locator;
  readonly confirmation: Locator;

  constructor(private readonly page: Page) {
    this.promoCode = page.getByTestId(CheckoutPage.PROMO_CODE);
    this.confirmButton = page.getByTestId(CheckoutPage.CONFIRM_ORDER);
    this.confirmation = page.getByTestId(CheckoutPage.ORDER_CONFIRMATION);
  }

  async goto(): Promise<void> {
    await this.page.goto('/checkout');
  }

  async applyPromo(code: string): Promise<void> {
    await this.promoCode.fill(code);
    await this.page.getByTestId(CheckoutPage.APPLY_PROMO).click();
  }

  async confirmOrder(): Promise<void> {
    await this.confirmButton.click();
  }
}
