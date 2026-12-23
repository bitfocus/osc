import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['tests/**/*.test.ts'],
		coverage: {
			provider: 'v8',
			include: ['src/**/*.ts'],
			// Type declarations only
			exclude: ['src/types.ts', 'src/**/*.d.ts'],
			reporter: ['text', 'html'],
			// Floors that catch a real drop in coverage, without demanding a test for every line
			thresholds: {
				lines: 90,
				functions: 90,
				branches: 85,
				statements: 90,
			},
		},
	},
})
