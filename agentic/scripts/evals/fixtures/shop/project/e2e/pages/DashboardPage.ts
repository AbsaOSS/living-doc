/* =============================================================================
 * LIVING DOC — FEAT-002 · Dashboard
 * =============================================================================
 * surface_type:          UI
 * route:                 /auth/dashboard
 * owners:                Shop Team
 * purpose:               The landing page a signed-in shopper sees, with the header menu.
 * user_stories:          US-001
 * functionalities:       none
 * external_dependencies: shop-api
 * page-object:           DashboardPage.ts
 * ============================================================================= */

import type { Locator, Page } from '@playwright/test';

export class DashboardPage {
  static readonly USER_MENU = 'user-menu-button';
  static readonly DASHBOARD = 'dashboard-page';
  static readonly NAV_ORDERS = 'nav-orders';
  static readonly NAV_CHECKOUT = 'nav-checkout';
  static readonly NAV_SETTINGS = 'nav-settings';

  readonly userMenu: Locator;
  readonly dashboard: Locator;

  constructor(private readonly page: Page) {
    this.userMenu = page.getByTestId(DashboardPage.USER_MENU);
    this.dashboard = page.getByTestId(DashboardPage.DASHBOARD);
  }

  async goto(): Promise<void> {
    await this.page.goto('/auth/dashboard');
  }

  async openCheckout(): Promise<void> {
    await this.page.getByTestId(DashboardPage.NAV_CHECKOUT).click();
  }
}
