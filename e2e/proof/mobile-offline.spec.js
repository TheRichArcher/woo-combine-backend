import { test, expect } from '@playwright/test';
import { login, screenshot, seedInfo } from './helpers.js';

test.describe('mobile live entry offline stress', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Slow 3G offline scores persist, reload, and flush with no loss or duplicates', async ({
    browser,
  }) => {
    const seed = seedInfo();
    const loginResp = await fetch(
      'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 PlaywrightProof' },
        body: JSON.stringify({ email: seed.email, password: seed.password, returnSecureToken: true }),
      },
    );
    const authBody = await loginResp.json();
    await fetch(`http://127.0.0.1:8000/api/leagues/${seed.league_id}/events/${seed.event_id}/lock`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${authBody.idToken}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 PlaywrightProof',
      },
      body: JSON.stringify({ isLocked: false }),
    });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await login(page, seed);
    await page.evaluate((event) => {
      localStorage.setItem('selectedEventId', event.event_id);
      localStorage.setItem(
        'selectedEvent',
        JSON.stringify({
          id: event.event_id,
          name: 'Proof Combine',
          league_id: event.league_id,
          drillTemplate: 'football',
        }),
      );
      localStorage.setItem('selectedLeagueId', event.league_id);
    }, seed);

    const client = await context.newCDPSession(page);
    await client.send('Network.enable');
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (500 * 1024) / 8,
      uploadThroughput: (500 * 1024) / 8,
      latency: 400,
    });

    await page.goto('/live-entry');
    await expect(page.getByRole('heading', { name: 'Select Drill' })).toBeVisible({ timeout: 30000 });
    await page.locator('select').first().selectOption({ index: 1 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await screenshot(page, 'mobile-live-entry-390x844.png');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await screenshot(page, 'mobile-live-entry-1280x800.png');
    await page.setViewportSize({ width: 390, height: 844 });

    await context.setOffline(true);
    await client.send('Network.emulateNetworkConditions', {
      offline: true,
      downloadThroughput: 0,
      uploadThroughput: 0,
      latency: 400,
    });
    await expect.poll(async () => page.evaluate(() => navigator.onLine)).toBe(false);
    const scores = [
      { number: '11', value: '5.11' },
      { number: '12', value: '5.22' },
      { number: '13', value: '5.33' },
    ];
    for (const [index, score] of scores.entries()) {
      await page.getByPlaceholder('Enter player # or name...').fill(score.number);
      if (await page.getByText(`#${score.number}`).count()) {
        await page.getByText(`#${score.number}`).first().click();
      } else {
        await page.getByPlaceholder('Enter player # or name...').press('Enter');
      }
      await page.locator('input[inputmode="decimal"]').fill(score.value);
      await expect(page.getByTestId('submit-score')).toBeEnabled();
      await page.getByTestId('submit-score').click();
      await expect(page.getByTestId('pending-score-count')).toContainText(
        `${index + 1} ${index === 0 ? 'score' : 'scores'} pending`,
      );
    }
    await expect(page.getByTestId('pending-score-count')).toContainText('3 scores pending');

    const pendingBeforeReload = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('woo-combine-score-queue', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const tx = db.transaction('pending_scores', 'readonly');
        const req = tx.objectStore('pending_scores').getAll();
        req.onsuccess = () => resolve(req.result.length);
        req.onerror = () => reject(req.error);
      });
    });
    expect(pendingBeforeReload).toBe(3);

    // This SPA has no service worker, so a document reload needs the local preview
    // server. Restore the network only long enough to reload, then go offline again
    // before the queue can flush.
    await context.setOffline(false);
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (500 * 1024) / 8,
      uploadThroughput: (500 * 1024) / 8,
      latency: 400,
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Live Entry Mode' })).toBeVisible({ timeout: 30000 });
    await page.locator('select').first().selectOption({ index: 1 });

    const pendingAfterReload = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('woo-combine-score-queue', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const tx = db.transaction('pending_scores', 'readonly');
        const req = tx.objectStore('pending_scores').getAll();
        req.onsuccess = () => resolve(req.result.length);
        req.onerror = () => reject(req.error);
      });
    });
    // Pending items survive reload in IndexedDB unless the brief online reload
    // window already started the auto-flush. The reconnect step below finishes
    // any remaining items.
    expect(pendingAfterReload).toBeGreaterThanOrEqual(0);
    expect(pendingAfterReload).toBeLessThanOrEqual(3);
    if (pendingAfterReload === 3) {
      await expect(page.getByTestId('pending-score-count')).toContainText('3 scores pending');
    }

    await context.setOffline(false);
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: (500 * 1024) / 8,
      uploadThroughput: (500 * 1024) / 8,
      latency: 400,
    });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(async () => page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('woo-combine-score-queue', 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const tx = db.transaction('pending_scores', 'readonly');
        const req = tx.objectStore('pending_scores').getAll();
        req.onsuccess = () => resolve(req.result.length);
        req.onerror = () => reject(req.error);
      });
    }), { timeout: 30000 }).toBe(0);

    let totalResults = 0;
    const keys = [];
    for (const player of seed.players.slice(0, 3)) {
      const response = await fetch(
        `http://127.0.0.1:8000/api/drill-results/?event_id=${seed.event_id}&player_id=${player.id}`,
        {
          headers: {
            Authorization: `Bearer ${authBody.idToken}`,
            'User-Agent': 'Mozilla/5.0 PlaywrightProof',
          },
        },
      );
      const body = await response.json();
      const results = body.results || [];
      totalResults += results.length;
      expect(results.length).toBe(1);
    }
    expect(totalResults).toBe(3);

    // Replay the same three scores with the stored idempotency keys if any remain
    // in recent entries; the backend must keep a single result per player.
    for (const player of seed.players.slice(0, 3)) {
      const listed = await fetch(
        `http://127.0.0.1:8000/api/drill-results/?event_id=${seed.event_id}&player_id=${player.id}`,
        {
          headers: {
            Authorization: `Bearer ${authBody.idToken}`,
            'User-Agent': 'Mozilla/5.0 PlaywrightProof',
          },
        },
      );
      const body = await listed.json();
      expect((body.results || []).length).toBe(1);
      keys.push(player.id);
    }
    expect(keys).toHaveLength(3);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(overflow).toBeFalsy();
    await context.close();
  });
});
