import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/*.min.js',
      '**/fonts/**',
      'web/dist/**',
      'web/fwd/dist/**',
      'web/vendor/**',
      'container/mobilebar/vendor/**',
    ],
  },

  js.configs.recommended,

  {
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-self-compare': 'error',
      'no-duplicate-imports': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-control-regex': 'off',
      'no-useless-assignment': 'off',
    },
  },

  {
    files: ['container/**/*.mjs', 'ops/**/*.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs', 'web/**/*.mjs', 'docs/**/*.mjs', '*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  {
    files: ['container/mobilebar/toolbar.js', 'container/mobilebar/bootstrap.js', 'container/mobilebar/conn-card.js', 'container/mobilebar/fp-qr.js', 'container/mobilebar/fp-words.js', 'container/mobilebar/fp-view.js', 'container/mobilebar/handle-keys.js', 'container/mobilebar/ctrl-tunnel.js', 'container/mobilebar/ct-*.js', 'container/mobilebar/tab-cid.js', 'container/mobilebar/contention.js', 'container/mobilebar/relay-remint.js', 'container/mobilebar/origin-rekey.js', 'container/mobilebar/lan-hint.js', 'container/mobilebar/multibox-frame.js', 'container/mobilebar/path-open.js', 'container/mobilebar/path-pane.js', 'container/mobilebar/shot-capture.js', 'container/mobilebar/fwd-sheet.js', 'container/mobilebar/files-tree.js', 'container/mobilebar/voice-call.js', 'container/mobilebar/input-sheet.js', 'container/mobilebar/agent-kind.js', 'container/mobilebar/info-tip.js', 'container/mobilebar/link-quality.js', 'container/mobilebar/quality-switch.js', 'container/mobilebar/ime-shim.js', 'container/mobilebar/settings-ia.js', 'container/mobilebar/settings-frame.js', 'container/mobilebar/settings-view.js', 'container/mobilebar/link-mode.js', 'container/mobilebar/agent-usage-view.js', 'container/mobilebar/shell-*.js', 'container/mobilebar/tb-*.js', 'web/fwd/src/boot/fwd.js', 'web/fwd/src/boot/ws.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
  },
  {
    files: ['container/mobilebar/sw.js', 'web/fwd/src/boot/sw.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: { ...globals.serviceworker, ...globals.browser },
    },
  },

  {
    files: ['**/*.test.mjs'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: "AwaitExpression > NewExpression[callee.name='Promise'] > ArrowFunctionExpression > CallExpression[callee.name='setTimeout'][arguments.1.type='Literal'][arguments.1.value>=150]",
          message: 'fixed sleep in a test: poll a condition with a deadline, or name the window as a const and say why it is a negative wait',
        },
        {
          selector: "AwaitExpression > CallExpression[callee.name=/^(sleep|wait|delay)$/][arguments.0.type='Literal'][arguments.0.value>=150]",
          message: 'fixed sleep in a test: poll a condition with a deadline, or name the window as a const and say why it is a negative wait',
        },
      ],
    },
  },
];
