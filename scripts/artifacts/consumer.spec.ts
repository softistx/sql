import { describe, expect, test } from 'bun:test';
import { consumerConfig, diagnosticsOf, probeSource } from './consumer';
import { NODENEXT } from './emit';

describe('diagnosticsOf', () => {
	const own =
		'../node_modules/@softistx/sql/dist/index.d.ts(1,15): error TS2834: x';
	const probe = 'index.ts(1,1): error TS2305: x';
	const global = 'error TS5023: Unknown compiler option.';
	const theirs =
		'../node_modules/zod/index.d.ts(1,1): error TS2304: Cannot find name.';
	const nested =
		'../node_modules/@softistx/sql/node_modules/zod/a.d.ts(1,1): error TS2304: x';

	test('splits ours from a dependency, and skips continuation lines', () => {
		const output = [own, '  more detail', probe, global, theirs, nested].join(
			'\n',
		);
		expect(diagnosticsOf(output, ['@softistx/sql'])).toEqual({
			ours: [own, probe, global],
			others: [theirs, nested],
		});
	});
});

describe('the consumer', () => {
	test('imports every subpath', () => {
		expect(probeSource(['a', 'a/b'])).toBe(
			'import * as m0 from "a";\nimport * as m1 from "a/b";\nexport const all = [m0, m1];\n',
		);
	});

	test('checks declarations: nothing emitted, skipLibCheck off', () => {
		expect(consumerConfig(NODENEXT)).toMatchObject({
			compilerOptions: {
				noEmit: true,
				skipLibCheck: false,
				moduleResolution: 'NodeNext',
			},
		});
	});
});
