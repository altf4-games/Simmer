// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      'fixtures/**',
      'site/dist/**',
      '**/.wrangler/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': 'off',
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      // core is pure: no I/O. Enforced here and by a test.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:fs', 'fs', 'node:fs/*', 'fs/*'], message: 'core must not do file I/O' },
            {
              group: ['node:child_process', 'child_process'],
              message: 'core must not spawn processes',
            },
            {
              group: ['node:net', 'node:http', 'node:https', 'net', 'http', 'https'],
              message: 'core must not do network I/O',
            },
          ],
        },
      ],
    },
  },
);
