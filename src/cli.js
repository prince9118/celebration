import fs from 'node:fs';
import { CampaignRunner } from './campaign.js';
import { loadConfig } from './config.js';
import { createMailer } from './mailer.js';
import { getZonedDateParts } from './scheduler.js';
import { isValidEmail, Store } from './store.js';
import { renderDec25Email } from './template.js';

function getFlag(args, name, fallback = undefined) {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

function parseCsvLine(line) {
  const values = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  values.push(current.trim());
  return values;
}

async function runCli() {
  const [, , command = 'help', ...args] = process.argv;
  const config = loadConfig();
  const store = new Store(config.subscribersFile, config.deliveryLogFile);
  const mailer = createMailer(config);
  const local = getZonedDateParts(new Date(), config.timezone);

  if (command === 'preview') {
    const year = Number(getFlag(args, '--year', local.year));
    const subscriber = {
      email: 'preview@example.com',
      name: 'Sample Subscriber',
      unsubscribeToken: 'sample-unsubscribe-token',
    };
    const rendered = renderDec25Email({ subscriber, config, year, template: store.getTemplate() });
    const result = await mailer.sendEmail(
      {
        to: subscriber.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
        unsubscribeUrl: rendered.unsubscribeUrl,
      },
      { dryRun: true, folder: 'preview' }
    );
    console.log('Preview email written to:', result.filePath);
    console.log('Subject:', rendered.subject);
    console.log('Unsubscribe URL:', rendered.unsubscribeUrl);
    return;
  }

  if (command === 'send') {
    const year = Number(getFlag(args, '--year', local.year));
    const limitFlag = getFlag(args, '--limit');
    const dryRun = args.includes('--dry-run') ? true : config.mailMode === 'dry-run';
    const runner = new CampaignRunner({ config, store, mailer });
    const summary = await runner.run({
      year,
      dryRun,
      limit: limitFlag ? Number(limitFlag) : Infinity,
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  if (command === 'import') {
    const filePath = args[0];
    if (!filePath || !fs.existsSync(filePath)) {
      console.error('Usage: node src/cli.js import <path-to-csv> [--consent-source "label"]');
      process.exitCode = 1;
      return;
    }

    const consentSource = getFlag(args, '--consent-source', 'csv-opt-in-import');
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      console.log('CSV file is empty.');
      return;
    }

    const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    const hasHeader = header.includes('email');
    const emailIdx = hasHeader ? header.indexOf('email') : 0;
    const nameIdx = hasHeader ? header.indexOf('name') : 1;
    const startIdx = hasHeader ? 1 : 0;

    let added = 0;
    let skipped = 0;
    let invalid = 0;

    for (let i = startIdx; i < lines.length; i += 1) {
      const cols = parseCsvLine(lines[i]);
      const email = cols[emailIdx] || '';
      const name = nameIdx >= 0 ? cols[nameIdx] || '' : '';
      if (!isValidEmail(email)) {
        invalid += 1;
        continue;
      }
      const res = store.addOrUpdateSubscriber({
        email,
        name,
        consentSource,
        preConfirmed: true,
      });
      if (res.alreadySubscribed) {
        skipped += 1;
      } else {
        added += 1;
      }
    }

    console.log(JSON.stringify({ added, skipped, invalid, consentSource }, null, 2));
    return;
  }

  console.log(`Dec 25 Email Service CLI

Commands:
  node src/cli.js preview [--year 2026]
  node src/cli.js send [--year 2026] [--dry-run] [--limit 10]
  node src/cli.js import <subscribers.csv> [--consent-source "signup-form"]
`);
}

runCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
