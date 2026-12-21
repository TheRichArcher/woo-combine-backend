import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'

const sharedRules = {
  // Ban raw hex/rgb colors in strings
  'no-restricted-syntax': [
    'warn',
    {
      selector: "Literal[value=/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/]",
      message: 'Use design tokens (Tailwind token classes or CSS variables) instead of raw hex colors.'
    }
  ],
  ...js.configs.recommended.rules,
  ...reactHooks.configs.recommended.rules,
  'no-unused-vars': ['warn', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_' }],
  'react-refresh/only-export-components': [
    'warn',
    { allowConstantExport: true },
  ],
  // Additional code quality rules (warnings for gradual improvement)
  'no-console': ['warn', { allow: ['warn', 'error'] }],
  'no-debugger': 'error',
  'prefer-const': 'warn',
  'no-var': 'warn',
  'eqeqeq': ['warn', 'always'],
  'no-duplicate-imports': 'warn',
  'no-unused-expressions': 'warn',
  // Function declarations are hoisted; const handlers are commonly referenced
  // from later callbacks. Keep class TDZ checks, relax function/variable order.
  'no-use-before-define': ['error', {
    functions: false,
    classes: true,
    variables: false,
    allowNamedExports: false
  }],
}

export default [
  { ignores: ['dist', 'coverage', 'junit.xml'] },
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: sharedRules,
  },
  {
    files: [
      '**/*.{test,spec}.{js,jsx}',
      '**/__tests__/**/*.{js,jsx}',
      'src/setupTests.js',
    ],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.jest,
      },
    },
  },
]
