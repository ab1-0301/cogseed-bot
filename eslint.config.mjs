import tseslint from 'typescript-eslint';

const typescript = ['src/main/**/*.ts', 'src/shared/**/*.ts', 'test/backend/**/*.ts', 'vitest.config.ts'];
const commonRules = {
  'no-empty': 'error',
  'no-debugger': 'error',
  'no-unreachable': 'error',
};

export default [
  { ignores: ['dist/**', 'node_modules/**', 'src/renderer-next/**', 'src/renderer/**', 'resources/**', 'scripts/**'] },
  ...tseslint.configs.recommended.map(config => ({ ...config, files: typescript })),
  {
    files: typescript,
    rules: { ...commonRules, '@typescript-eslint/no-unused-vars': 'error', '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    files: ['bin/run-skill.cjs', 'eslint.config.mjs'],
    rules: { ...commonRules, 'no-unused-vars': 'error' },
  },
];
