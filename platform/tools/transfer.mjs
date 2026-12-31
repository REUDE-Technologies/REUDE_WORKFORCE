import { source, inventory } from './source.mjs';
import { move, destination } from './copy.mjs';

const option = process.argv[2];
try {
  if (option === '--inventory') {
    console.log('OFFICE_COUNTS ' + JSON.stringify(await inventory(source())));
  } else {
    const chosen = process.argv[3];
    const { TRANSFER_ORIGIN, REUDE_TRANSFER_SECRET, CONFIRMED_MAINTENANCE } = process.env;
    if (
      !['--stage', '--activate', '--verify'].includes(option) ||
      !chosen ||
      chosen !== TRANSFER_ORIGIN ||
      CONFIRMED_MAINTENANCE !== 'source-is-quiet'
    ) {
      throw new Error('Destination must be verified and staff writes paused.');
    }
    const result = await move(source(), destination(chosen, REUDE_TRANSFER_SECRET), option.slice(2));
    const { records, counters, logins, events, files } = result;
    console.log(option, 'verified', JSON.stringify({ records, counters, logins, events, files }));
  }
} catch (error) {
  // Never dump raw database messages, credentials, server bodies or row data.
  const safe = [
    'A larger migration is required.',
    'Review files before migrating.',
    'Destination must already be staged.',
    'Destination is not empty.',
    'Source changed. Keep target unavailable.',
    'Destination must be verified and staff writes paused.',
    'The source and destination do not agree. Do not switch users.',
    'Invalid or inconsistent office snapshot.',
    'Invalid destination.',
    'Missing migration secret.',
  ];
  const msg =
    safe.includes(error.message) ||
    /^Target refused (stage|activate|check) \(\d{3}\)\.$/.test(error.message)
      ? error.message
      : 'Operation not confirmed. Check database, credentials and destination.';
  console.error('STOPPED:', msg);
  process.exitCode = 1;
}
