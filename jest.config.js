/**
 * Unit tests (jest-expo preset: React Native transforms and native-module
 * mocks, so hooks and stores run under Node). Device tests and real renders
 * stay out of CI, cf. README §Tests and CI.
 */
module.exports = {
  preset: 'jest-expo/ios',
  // No babel.config.js in the app (Metro applies babel-preset-expo by
  // default): give babel-jest the same preset without touching the build.
  transform: {
    '\\.[jt]sx?$': ['babel-jest', { presets: ['babel-preset-expo'] }],
  },
  setupFiles: ['<rootDir>/test/setup.ts'],
  testMatch: ['<rootDir>/src/**/__tests__/**/*.test.ts?(x)'],
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  collectCoverageFrom: [
    'src/{api,workflows,hooks,store,utils}/**/*.{ts,tsx}',
    '!src/**/__tests__/**',
  ],
  coverageReporters: ['text-summary', 'json-summary'],
  // Strict floor on the two layers a silent break costs most: the graph
  // patching and matching, and the ComfyUI client. The rest is guarded by
  // scripts/coverage-gate.mjs (no drop against the PR base).
  coverageThreshold: {
    './src/workflows/': { lines: 90, statements: 90 },
    './src/api/': { lines: 90, statements: 90 },
  },
};
