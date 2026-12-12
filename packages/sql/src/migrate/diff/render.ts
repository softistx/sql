import type { Step } from './types';

/** Renders steps as a SQL file. Destructive steps are commented out unless allowed. */
export function renderSteps(
	steps: readonly Step[],
	allowDestructive = false,
): string {
	return `${steps
		.map((s) => {
			const body = `${s.sql};`;
			if (s.note !== undefined && !s.destructive)
				return `-- REVIEW: detected rename, ${s.note}\n${body}`;
			if (s.destructive && !allowDestructive)
				return `-- REVIEW: ${s.review ?? 'destructive step'}. Uncomment to apply.\n${body
					.split('\n')
					.map((l) => `-- ${l}`)
					.join('\n')}`;
			return s.review === undefined ? body : `-- REVIEW: ${s.review}\n${body}`;
		})
		.join('\n\n')}\n`;
}
