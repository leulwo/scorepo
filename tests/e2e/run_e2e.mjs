import fs from 'node:fs';
import path from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
    const opts = {
        tier: 'smoke',
        target: process.env.E2E_TARGET || 'dev',
        filter: null,
        headed: false
    };

    for (const arg of argv) {
        if (arg.startsWith('--tier=')) {
            opts.tier = arg.slice('--tier='.length).trim().toLowerCase();
        } else if (arg.startsWith('--target=')) {
            opts.target = arg.slice('--target='.length).trim().toLowerCase();
        } else if (arg.startsWith('--filter=')) {
            opts.filter = arg.slice('--filter='.length);
        } else if (arg === '--headed') {
            opts.headed = true;
        } else if (arg === '--help' || arg === '-h') {
            console.log(
                'Usage: node tests/e2e/run_e2e.mjs [--tier=smoke|1|2|3|4|all] [--target=dev|dist] [--filter=<pattern>] [--headed]'
            );
            process.exit(0);
        }
    }
    return opts;
}

function resolveTestFiles(tier) {
    const allFiles = fs.readdirSync(__dirname)
        .filter((f) => f.endsWith('.test.mjs'))
        .sort();

    let matched;
    switch (tier) {
        case 'smoke':
            matched = allFiles.filter((f) => f === 'smoke.test.mjs');
            break;
        case '1':
        case '2':
        case '3':
        case '4':
            matched = allFiles.filter((f) => f.startsWith(`tier${tier}_`));
            break;
        case 'all':
            matched = allFiles;
            break;
        default:
            throw new Error(`Invalid --tier="${tier}". Expected smoke, 1, 2, 3, 4, or all.`);
    }

    return matched.map((f) => path.join(__dirname, f));
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.target !== 'dev' && opts.target !== 'dist') {
        throw new Error(`Invalid --target="${opts.target}". Expected dev or dist.`);
    }

    process.env.E2E_TARGET = opts.target;
    if (opts.headed) {
        process.env.E2E_HEADLESS = '0';
    }

    const files = resolveTestFiles(opts.tier);
    if (files.length === 0) {
        console.log(`[E2E] No test files found for tier="${opts.tier}" in ${__dirname}. Nothing to run.`);
        process.exit(0);
    }

    console.log(`[E2E] Running tier="${opts.tier}" target="${opts.target}" headed=${opts.headed} (${files.length} file(s))`);

    let passed = 0;
    let failed = 0;
    let suiteFailures = 0;
    let skipped = 0;

    const stream = run({
        files,
        concurrency: false,
        testNamePatterns: opts.filter ? [new RegExp(opts.filter)] : undefined
    });

    stream.on('test:pass', (ev) => {
        if (ev.details?.type !== 'suite') passed++;
    });
    stream.on('test:fail', (ev) => {
        if (ev.details?.type === 'suite') suiteFailures++;
        else failed++;
    });
    stream.on('test:skip', (ev) => {
        if (ev.details?.type !== 'suite') skipped++;
    });

    stream.compose(spec).pipe(process.stdout);

    await new Promise((resolve, reject) => {
        stream.on('end', resolve);
        stream.on('error', reject);
    });

    console.log(
        `\n[E2E Summary] passed=${passed} failed=${failed} skipped=${skipped}` +
        (suiteFailures > 0 ? ` suiteFailures=${suiteFailures}` : '')
    );
    if (failed > 0 || suiteFailures > 0) {
        process.exit(1);
    }
}

main().catch((err) => {
    console.error(`[E2E Error] ${err.message}`);
    process.exit(1);
});
