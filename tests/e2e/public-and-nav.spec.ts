import { expect, test } from '@playwright/test';

test.describe('Public Site & API Health', () => {
  test('landing page renders required messaging and has no console errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await expect(
      page.getByRole('heading', {
        name: /Find website problems\. Understand them\. Fix them with confidence\./i,
      })
    ).toBeVisible();

    await expect(page.getByRole('link', { name: /Open SitePilot AI/i })).toBeVisible();
    await expect(page.getByText(/Controlled Improvement Pipeline/i)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('auth pages load cleanly', async ({ page }) => {
    await page.goto('/auth/login');
    await expect(page.getByRole('heading', { name: /Sign in to SitePilot AI/i })).toBeVisible();

    await page.goto('/auth/signup');
    await expect(page.getByRole('heading', { name: /Create your account/i })).toBeVisible();
  });

  test('health endpoint returns ok with no-store header', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.ok()).toBe(true);
    expect(res.headers()['cache-control']).toContain('no-store');
    const json = await res.json();
    expect(json.status).toBe('ok');
    expect(json.service).toBe('sitepilot-ai');
  });

  test('protected endpoints reject unauthenticated access with 401', async ({ request }) => {
    const sitesRes = await request.get('/api/sites');
    expect(sitesRes.status()).toBe(401);

    const fixesRes = await request.get('/api/fixes');
    expect(fixesRes.status()).toBe(401);
  });
});
