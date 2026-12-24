import js from '@eslint/js';
import vitest from '@vitest/eslint-plugin';
import prettier from 'eslint-config-prettier';
import jsdoc from 'eslint-plugin-jsdoc';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import leyyo from '@leyyo/cli-eslint';

export default defineConfig(
  {
    ignores: ['**/dist/', '**/coverage/', '**/src/assets/', '**/node_modules/'],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      // Rules that need type information use the nearest tsconfig.json.
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // Type imports with `import type`; together with verbatimModuleSyntax this keeps the output explicit.
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      // Catches missing cases in switches over unions and enums.
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // In a decorator-based platform, empty classes that carry decorators (e.g. @Injectable) are legitimate.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },
  {
    // Public API documentation: every exported declaration of library and app sources needs JSDoc.
    files: ['workspaces/*/src/**/*.ts'],
    ...jsdoc.configs['flat/recommended-typescript-error'],
    rules: {
      ...jsdoc.configs['flat/recommended-typescript-error'].rules,
      'jsdoc/require-jsdoc': [
        'error',
        {
          publicOnly: true,
          require: {
            FunctionDeclaration: true,
            ClassDeclaration: true,
            MethodDefinition: true,
            ArrowFunctionExpression: true,
          },
          contexts: [
            'TSInterfaceDeclaration',
            'TSTypeAliasDeclaration',
            'TSEnumDeclaration',
            'ExportNamedDeclaration > VariableDeclaration',
          ],
          checkConstructors: false,
        },
      ],
      // Types come from TypeScript; @param/@returns are written only where they add information.
      'jsdoc/require-param': 'off',
      'jsdoc/require-returns': 'off',
    },
  },
  {
    files: ['**/test/**/*.ts'],
    ...vitest.configs.recommended,
  },
  {
    // Every it/test title starts with its id (`[server-t1290] ...`); a describe carries none.
    files: ['**/test/**/*.ts'],
    rules: {
      // Tests assert with node:assert and testMatch of @leyyo/core/testing (the leyyo `tst` rule).
      'vitest/expect-expect': [
        'error',
        { assertFunctionNames: ['assert', 'assert.*', 'testMatch.*', 'expectTypeOf'] },
      ],
      // The second argument is the message shown on failure.
      'vitest/valid-expect': ['error', { maxArgs: 2 }],
      'vitest/valid-title': [
        'error',
        {
          mustMatch: {
            describe: ['^[^[]', 'A describe title carries no id'],
            it: ['^\\[[a-z0-9]+-t\\d+\\] ', 'Start the title with its id, e.g. [server-t1290]'],
            test: ['^\\[[a-z0-9]+-t\\d+\\] ', 'Start the title with its id, e.g. [server-t1290]'],
          },
        },
      ],
    },
  },
  {
    // Config files work with loosely typed external libraries.
    files: ['**/*.config.ts', 'vitest.shared.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
  {
    // Every decorator of a class or a member on its own line above it (cli-672).
    plugins: { leyyo: leyyo },
    rules: {
      'leyyo/decorator-own-line': 'error',
      'leyyo/developer-warning-key': 'error',
    },
  },
  prettier,
);
