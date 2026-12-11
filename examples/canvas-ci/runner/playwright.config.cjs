const output = process.env.CANVAS_RESULTS;
module.exports = {
  testDir: process.cwd() + '/tests/src/Playwright',
  testMatch: '**/componentOperations.spec.ts',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 120000,
  expect: { timeout: 20000 },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  use: {
    baseURL: process.env.DRUPAL_TEST_BASE_URL,
    viewport: { width: 1920, height: 1080 },
    testIdAttribute: 'data-testid',
    serviceWorkers: 'block',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  outputDir: output + '/artifacts',
  reporter: [['list'], ['json', { outputFile: output + '/results.json' }]],
};
