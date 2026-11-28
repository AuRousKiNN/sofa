import reactHooks from 'eslint-plugin-react-hooks';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const noUnvalidatedTypeAssertions = [
  {
    selector:
      'TSAsExpression:not([typeAnnotation.type="TSTypeReference"][typeAnnotation.typeName.name="const"]):not([typeAnnotation.type="TSUnknownKeyword"])',
    message:
      '禁止未校验的 as 类型断言；请改用 Zod schema（apps/web/src/api/schemas.ts）、类型守卫（如 scripts/fixtures/web-test-harness.ts 的 isRecord）或 satisfies。',
  },
  {
    selector: 'TSTypeAssertion',
    message:
      '禁止尖括号类型断言；请改用 Zod schema（apps/web/src/api/schemas.ts）、类型守卫（如 scripts/fixtures/web-test-harness.ts 的 isRecord）或 satisfies。',
  },
];

const noTailwindClassAssertions = [
  {
    selector: 'MemberExpression[property.name="classList"]',
    message:
      '前端测试禁止断言 Tailwind 类名（classList）；请改用语义角色（role）、aria-*、data-* 属性或可观察行为。',
  },
  {
    selector: 'MemberExpression[property.name="className"]',
    message:
      '前端测试禁止断言 Tailwind 类名（className）；请改用语义角色（role）、aria-*、data-* 属性或可观察行为。',
  },
  {
    selector:
      'CallExpression[callee.property.name="getAttribute"][arguments.0.value="class"]',
    message:
      '前端测试禁止断言 Tailwind 类名（getAttribute("class")）；请改用语义角色（role）、aria-*、data-* 属性或可观察行为。',
  },
  {
    selector: 'CallExpression[callee.property.name=/^getTone.*Class(es)?$/]',
    message:
      '前端测试禁止调用样式类辅助函数断言 Tailwind 类名；请改用语义角色（role）、aria-*、data-* 属性或可观察行为。',
  },
];

export default defineConfig(
  globalIgnores(['**/dist/**', '**/node_modules/**']),
  {
    name: 'sofa/linter',
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
  },
  {
    name: 'sofa/typescript',
    files: ['src/**/*.ts', 'scripts/**/*.ts'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        { ignoreVoid: false },
      ],
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    name: 'sofa/web',
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/web/vite.config.ts'],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
    ],
    plugins: {
      'react-hooks': reactHooks,
    },
    languageOptions: {
      parserOptions: {
        project: ['./apps/web/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      '@typescript-eslint/no-floating-promises': [
        'error',
        { ignoreVoid: true },
      ],
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  {
    name: 'sofa/strict-type-discipline',
    files: ['apps/web/src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'error',
      'no-restricted-syntax': ['error', ...noUnvalidatedTypeAssertions],
    },
  },
  {
    name: 'sofa/web-tests-no-tailwind',
    files: ['scripts/web-*.test.ts', 'scripts/project-navigation.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...noUnvalidatedTypeAssertions,
        ...noTailwindClassAssertions,
      ],
    },
  },
  {
    name: 'sofa/test-harness-imports',
    files: ['scripts/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'esbuild',
              message:
                '测试禁止直接导入 esbuild；请改用 scripts/fixtures/web-test-harness.ts 提供的打包夹具。',
            },
            {
              name: 'happy-dom',
              message:
                '测试禁止直接导入 happy-dom；请改用 scripts/fixtures/web-test-harness.ts 提供的挂载夹具与类型。',
            },
            {
              name: 'node:vm',
              message:
                '测试禁止直接导入 node:vm；请改用 scripts/fixtures/web-test-harness.ts 的 evaluateBundledModule。',
            },
            {
              name: 'react-dom',
              allowTypeImports: true,
              message:
                '测试禁止值导入 react-dom；请改用 scripts/fixtures/web-test-harness.ts 的 mountReactDom（仅允许 import type）。',
            },
            {
              name: 'react-dom/client',
              allowTypeImports: true,
              message:
                '测试禁止值导入 react-dom/client；请改用 scripts/fixtures/web-test-harness.ts 的 mountReactDom（仅允许 import type）。',
            },
          ],
        },
      ],
    },
  },
  {
    name: 'sofa/config',
    files: ['eslint.config.js'],
    extends: [js.configs.recommended],
  },
);
