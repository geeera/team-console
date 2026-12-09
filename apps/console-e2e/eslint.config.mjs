import baseConfig from '../../eslint.config.mjs';

export default [
  ...baseConfig,
  {
    // The whole project is test code: Playwright specs, their fixtures and helpers may use test-only entry points.
    rules: {
      'no-restricted-imports': 'off',
    },
  },
];
