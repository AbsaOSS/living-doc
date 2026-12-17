/* =============================================================================
 * LIVING DOC — FEAT-003 · Orders
 * =============================================================================
 * surface_type:          UI
 * route:                 /orders
 * owners:                Shop Team
 * purpose:               The shopper's order history, filterable by text.
 * user_stories:          US-002
 * functionalities:       none
 * external_dependencies: shop-api
 * page-object:           OrdersPage.ts
 * ============================================================================= */

import type { Locator, Page } from '@playwright/test';

export class OrdersPage {
  static readonly ORDERS = 'orders-page';
  static readonly FILTER = 'order-filter';
  static readonly ORDER_ROW = 'order-row';

  readonly filter: Locator;
  readonly rows: Locator;

  constructor(private readonly page: Page) {
    this.filter = page.getByTestId(OrdersPage.FILTER);
    this.rows = page.getByTestId(OrdersPage.ORDER_ROW);
  }

  async goto(): Promise<void> {
    await this.page.goto('/orders');
  }

  async filterBy(text: string): Promise<void> {
    await this.filter.fill(text);
  }
}
