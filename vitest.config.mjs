import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/**/*.test.js'],
        globals: true,
        // 5 seconds is too short for the page tests when the PC is busy with all
        // of them at once.
        testTimeout: 15000,
        setupFiles: ['tests/setup/every-file.js'],
    },
});
