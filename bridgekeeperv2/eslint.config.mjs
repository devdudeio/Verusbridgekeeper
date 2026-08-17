import tseslint from 'typescript-eslint';

export default tseslint.config(
    {
        ignores: ['dist/**', 'node_modules/**'],
    },
    ...tseslint.configs.recommended,
    {
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            parserOptions: {
                project: './tsconfig.test.json',
            },
        },
        rules: {
            // Type-aware rules, now errors. They were introduced as warnings
            // because 39 violations existed; those are fixed, and three of
            // them were real — a boolean awaited as a promise in both
            // cli-tool provider builders, three dropped rejections in the
            // reconnect path, and an async signal handler whose promise node
            // discards. Warnings that nobody has to clear do not stay at
            // zero.
            '@typescript-eslint/no-floating-promises': 'error',
            '@typescript-eslint/await-thenable': 'error',
            '@typescript-eslint/no-misused-promises': 'error',
            '@typescript-eslint/no-unnecessary-condition': 'error',
            '@typescript-eslint/no-unused-vars': [
                'error',
                { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
            ],
            '@typescript-eslint/explicit-function-return-type': 'off',
            '@typescript-eslint/no-explicit-any': 'error',
            'no-console': 'off',
        },
    },
);
