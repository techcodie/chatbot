import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

test('onboarding: sign up, name the assistant, add a document, watch it read, ask in the live preview, copy the snippet', async ({ page }) => {
  const stamp = Date.now().toString(36);
  await page.goto('/signup');
  await page.getByLabel('Your name').fill('Asha Test');
  await page.getByLabel('Email').fill(`e2e-${stamp}@example.test`);
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByLabel('Shop or team name (optional)').fill(`E2E Tailors ${stamp}`);
  await page.getByRole('button', { name: 'Create account' }).click();

  // Step 1: name it (without the library, so the answer must come from the uploaded file).
  await expect(page.getByRole('heading', { name: /Name your assistant/ })).toBeVisible();
  await page.getByLabel('Assistant name').fill('Tailoring helper');
  await page.getByRole('switch', { name: /Start with the costume library/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Step 2: add a document.
  await expect(page.getByRole('heading', { name: 'Give it a document' })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL('./fixtures/tailoring-notes.txt', import.meta.url)));

  // Step 3: watch it being read.
  await expect(page.getByRole('heading', { name: 'Read and ready' })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/\d+ passages?, ready to answer/)).toBeVisible();

  // Step 4: ask in the live preview (the real widget, inline).
  await expect(page.getByRole('heading', { name: /Ask it, typed or spoken/ })).toBeVisible({ timeout: 10_000 });
  const box = page.getByRole('combobox', { name: 'Your question' });
  await expect(box).toBeVisible({ timeout: 20_000 });
  await box.fill('How wide is the facing on a lehenga hem?');
  await box.press('Enter');
  const card = page.locator('section.card', { hasText: 'tailoring notes' }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('5 cm');

  // Step 5: the snippet.
  await page.getByRole('button', { name: 'Put it on my website' }).click();
  await expect(page.getByRole('heading', { name: 'Copy the snippet' })).toBeVisible();
  await expect(page.locator('pre code')).toContainText('data-bot="pk_live_');
});
