/* =============================================================================
 * LIVING DOC — FEAT-005 · Settings
 * =============================================================================
 * surface_type:          UI
 * route:                 /settings
 * owners:                Shop Team
 * purpose:               Where a shopper edits the display name and notification choices.
 * user_stories:          US-003
 * functionalities:       none
 * external_dependencies: shop-api
 * page-object:           SettingsPage.ts
 * ============================================================================= */

import type { Locator, Page } from '@playwright/test';

export class SettingsPage {
  static readonly SETTINGS = 'settings-page';
  static readonly TAB_PROFILE = 'tab-profile';
  static readonly TAB_NOTIFICATIONS = 'tab-notifications';
  static readonly DISPLAY_NAME = 'display-name';
  static readonly SAVE = 'save-settings';

  readonly displayName: Locator;

  constructor(private readonly page: Page) {
    this.displayName = page.getByTestId(SettingsPage.DISPLAY_NAME);
  }

  async goto(): Promise<void> {
    await this.page.goto('/settings');
  }

  async saveDisplayName(name: string): Promise<void> {
    await this.displayName.fill(name);
    await this.page.getByTestId(SettingsPage.SAVE).click();
  }
}
