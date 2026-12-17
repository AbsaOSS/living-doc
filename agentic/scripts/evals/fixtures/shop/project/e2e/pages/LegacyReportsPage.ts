/* =============================================================================
 * LIVING DOC — FEAT-006 · Legacy Reports
 * =============================================================================
 * surface_type:          UI
 * route:                 /legacy-reports
 * owners:                Shop Team
 * purpose:               The old reports table, opened by its address only.
 * user_stories:          none
 * functionalities:       none
 * external_dependencies: shop-api
 * page-object:           LegacyReportsPage.ts
 * ============================================================================= */

import type { Locator, Page } from '@playwright/test';

export class LegacyReportsPage {
  static readonly REPORTS = 'legacy-reports-page';
  static readonly TABLE = 'report-table';

  readonly table: Locator;

  constructor(private readonly page: Page) {
    this.table = page.getByTestId(LegacyReportsPage.TABLE);
  }

  async goto(): Promise<void> {
    await this.page.goto('/legacy-reports');
  }
}
