import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { CheckoutPage } from '../pages/CheckoutPage';

const { Given, When, Then } = createBdd();

// TEST_USERID and TEST_PASSWORD come from .env.playwright, loaded by playwright.config.ts.
Given('a signed-in shopper is on the checkout page', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(process.env.TEST_USERID ?? '');
  await page.getByTestId('input-password').fill(process.env.TEST_PASSWORD ?? '');
  await page.getByTestId('btn-sign-in').click();
  await page.waitForURL('**/auth/dashboard');
  await new CheckoutPage(page).goto();
});

When('the shopper confirms the order', async ({ page }) => {
  await new CheckoutPage(page).confirmOrder();
});

When('the shopper applies the promo code {string}', async ({ page }, code: string) => {
  await new CheckoutPage(page).applyPromo(code);
});

Then('the order confirmation is displayed', async ({ page }) => {
  await expect(new CheckoutPage(page).confirmation).toBeVisible();
});

Then('the checkout page is still displayed', async ({ page }) => {
  await expect(page.getByTestId(CheckoutPage.CHECKOUT)).toBeVisible();
});
