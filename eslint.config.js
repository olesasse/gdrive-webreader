import js from '@eslint/js';
import html from 'eslint-plugin-html';
import globals from 'globals';

export default [
  {
    ignores: ['node_modules/**'],
  },
  {
    files: ['.lint/index.html'],
    plugins: { html },
    languageOptions: {
      globals: {
        ...globals.browser,
        google: 'readonly',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['src/client-*.html'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        google: 'readonly',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      // These files are pasted into one Apps Script HTML script, so names
      // defined in a sibling fragment are in scope at runtime.
      'no-undef': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': [
        'error',
        {
          vars: 'local',
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['src/**/*.gs'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        DriveApp: 'readonly',
        HtmlService: 'readonly',
        LockService: 'readonly',
        ScriptApp: 'readonly',
        UrlFetchApp: 'readonly',
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': [
        'error',
        {
          vars: 'local',
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
];
