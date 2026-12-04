import { expect, test } from '@playwright/test';

const DEMO = process.env.E2E_DEMO ?? 'http://localhost:4802';

test('demo shop: open the widget, ask, get an answer card that names its source', async ({ page }) => {
  await page.goto(DEMO);
  const launcher = page.getByRole('button', { name: /Open chat with/ });
  await expect(launcher).toBeVisible();
  await launcher.click();
  const box = page.getByRole('combobox', { name: 'Your question' });
  await box.fill('How do I book a fitting?');
  await box.press('Enter');
  // The card's accessible name is "<kind> from <source title>".
  const card = page.getByRole('region', { name: /from Shop Guide/ }).or(page.locator('section.card', { hasText: 'Shop Guide' }));
  await expect(card.first()).toBeVisible();
  await expect(card.first()).toContainText(/fitting/i);
});

test('demo shop: a price question answers from the price list as a table', async ({ page }) => {
  await page.goto(DEMO);
  await page.getByRole('button', { name: /Open chat with/ }).click();
  const box = page.getByRole('combobox', { name: 'Your question' });
  await box.fill('Price of a silk dupatta');
  await box.press('Enter');
  const card = page.locator('section.card', { hasText: 'Price List' }).first();
  await expect(card).toBeVisible();
  await expect(card).toContainText(/₹\s?4,500/);
});
