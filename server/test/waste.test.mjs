import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseIcs,
  dayKey,
  shortLabel,
  wasteKind,
  groupByDay,
  wasteHints,
  sanitizeWaste,
  previewWaste,
  classify,
  compileRules,
  wasteEntries,
  WasteService,
  demoWasteEvents,
} from '../src/waste.js';
import { getServerLocale, setServerLocale } from '../src/i18n/index.js';

const SAMPLE = fs.readFileSync(new URL('./fixtures/waste-sample.ics', import.meta.url), 'utf8');
const cfg = sanitizeWaste({ enabled: true, url: 'https://example.org/ics' });

test('parses a pickup calendar (all-day events, VALARM, VTIMEZONE)', () => {
  const ev = parseIcs(SAMPLE);
  assert.equal(ev.length, 15);
  assert.deepEqual(ev[0], {
    date: '2026-11-05',
    summary: 'Biotonne Regelabfuhr',
    description: 'Abfuhrtermin: Biotonne Regelabfuhr Beispielkalender für die Tests von HomeApp, keine echten Termine.',
    location: 'Musterstraße 1, 12345 Musterstadt',
  });
  assert.deepEqual(new Set(ev.map((e) => wasteKind(e.summary).key)), new Set(['bio', 'rest', 'paper', 'yellow']));
  // the RRULEs of the time zone definition are not pickups
  assert.ok(ev.every((e) => e.date.startsWith('2026-')));
});

test('short labels and kinds', () => {
  assert.equal(shortLabel('Restmülltonne 2-wö.'), 'Restmülltonne');
  assert.equal(shortLabel('Wertstofftonne oder -sack 4-wö.'), 'Wertstofftonne');
  assert.equal(shortLabel('Biotonne Regelabfuhr'), 'Biotonne');
  assert.equal(wasteKind('Gelber Sack').key, 'yellow');
  assert.equal(wasteKind('Altglas').key, 'glass');
  assert.equal(wasteKind('Sondertermin').key, 'x:sondertermin');
});

test('line folding, escaped text, UTC times, RRULE and EXDATE', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'DTSTART:20260105T230000Z', // UTC: the day depends on the server time zone (6 January in Germany)
    'SUMMARY:Papier\\, Pappe',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;TZID=Europe/Berlin:20260101T070000',
    'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4',
    'EXDATE;TZID=Europe/Berlin:20260115T070000',
    'SUMMARY:Rest',
    ' müll',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART;VALUE=DATE:20260110',
    'STATUS:CANCELLED',
    'SUMMARY:Bio',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const ev = parseIcs(ics);
  assert.deepEqual(
    ev.filter((e) => e.summary === 'Restmüll').map((e) => e.date),
    ['2026-01-01', '2026-01-29', '2026-02-12'],
  );
  assert.equal(ev.find((e) => e.summary === 'Papier, Pappe').date, dayKey(new Date(Date.UTC(2026, 0, 5, 23))));
  assert.ok(!ev.some((e) => e.summary === 'Bio'));
});

test('assignment: the field that names the kind, own kinds and names, ignored entries', () => {
  const events = [
    { date: '2026-11-02', summary: 'Abfuhr', description: 'Tour A' },
    { date: '2026-11-02', summary: 'Abfuhr', description: 'Tour B' },
    { date: '2026-11-03', summary: 'Abfuhr', description: 'Wertstoffhof geschlossen' },
    { date: '2026-11-04', summary: 'Gelber Sack' },
  ];
  // without an assignment the summary decides – "Abfuhr" says nothing
  assert.deepEqual(
    groupByDay(events).map((d) => d.items.map((i) => i.key)),
    [['x:abfuhr'], ['x:abfuhr'], ['yellow']],
  );
  const assignment = sanitizeWaste({
    field: 'description',
    mapping: [
      { entry: 'Tour A', kind: 'rest', label: 'Restmüll' },
      { entry: 'Tour B', kind: 'bio' },
      { entry: 'Wertstoffhof geschlossen', kind: 'ignore' },
      { entry: 'Gelber Sack', kind: 'auto', label: 'Gelbe Tonne' },
      { entry: 'Tour A', kind: 'paper' },
      { entry: 'unused', kind: 'auto' },
    ],
  });
  assert.equal(assignment.mapping.length, 4, 'repeated and ineffective rules are dropped');
  const days = groupByDay(events, [], compileRules(assignment));
  assert.deepEqual(
    days.map((d) => [d.date, d.items.map((i) => `${i.key}:${i.label}`)]),
    [
      ['2026-11-02', ['rest:Restmüll', 'bio:Tour B']],
      ['2026-11-04', ['yellow:Gelbe Tonne']],
    ],
    'an event without the chosen field falls back to its summary',
  );
  assert.equal(classify(events[2], compileRules(assignment)), null);
  assert.equal(
    classify({ summary: 'Sonderaktion' }, compileRules({ mapping: [{ entry: 'Sonderaktion', kind: 'other', label: 'Aktion' }] })).key,
    'x:aktion',
  );
  assert.equal(sanitizeWaste({ field: 'organizer' }).field, 'summary');

  const entries = wasteEntries(events);
  assert.deepEqual(
    entries.summary.map((e) => [e.text, e.count, e.auto.key]),
    [
      ['Abfuhr', 3, 'x:abfuhr'],
      ['Gelber Sack', 1, 'yellow'],
    ],
  );
  assert.deepEqual(
    entries.description.map((e) => e.text),
    ['Tour A', 'Tour B', 'Wertstoffhof geschlossen'],
  );
  assert.deepEqual(entries.location, []);
});

test('the preview of the settings page follows the unsaved assignment and reuses a tested address', async () => {
  let downloads = 0;
  const svc = new WasteService({
    fetchImpl: async () => (downloads++, { ok: true, text: async () => SAMPLE }),
    now: () => new Date(2026, 10, 4, 18),
  });
  const url = 'https://example.org/other';
  const first = await svc.preview({ url, fresh: true });
  assert.equal(first.next[0].items[0].key, 'bio');
  assert.ok(first.entries.description.length > 0 && first.entries.location.length === 1);
  const mapped = await svc.preview({ url, mapping: [{ entry: 'Biotonne Regelabfuhr', kind: 'ignore' }] });
  assert.ok(!mapped.next.some((d) => d.items.some((i) => i.key === 'bio')));
  assert.equal(downloads, 1, 'changing the assignment does not download again');
  await svc.preview({ url, fresh: true });
  assert.equal(downloads, 2, '"Test" downloads again');
  const upload = svc.importFile({ name: 'a.ics', content: SAMPLE });
  assert.equal((await svc.preview({ source: 'file', file: upload.file })).count, 15);
  await assert.rejects(svc.preview({ source: 'file', file: { name: 'x', importedAt: 1 } }), (err) => err.status === 404);
  svc.stop();
});

test('saved assignment drives dates, kinds and hints of the service', () => {
  const svc = new WasteService({ now: () => new Date(2026, 10, 4, 18) });
  const upload = svc.importFile({ name: 'a.ics', content: SAMPLE });
  svc.configure({ ...cfg, source: 'file', file: upload.file, mapping: [{ entry: 'Biotonne Regelabfuhr', kind: 'ignore' }] });
  assert.ok(!svc.kinds().some((k) => k.key === 'bio'));
  assert.ok(!svc.data().upcoming.some((d) => d.items.some((i) => i.key === 'bio')));
  svc.stop();
});

test('hints: the evening before from remindFrom, on the pickup day until remindUntil', () => {
  const days = groupByDay(parseIcs(SAMPLE));
  const at = (d, h, m = 0) => wasteHints(days, cfg, new Date(2026, 10, d, h, m));
  assert.deepEqual(at(4, 16, 59), []);
  const evening = at(4, 17);
  assert.equal(evening.length, 1);
  assert.equal(evening[0].id, 'waste:2026-11-05');
  assert.equal(evening[0].severity, 'warning');
  assert.match(evening[0].message.format('de'), /^Morgen wird abgeholt: Biotonne und Restmülltonne/);
  const morning = at(5, 9, 59);
  assert.match(morning[0].message.format('de'), /^Heute wird abgeholt/);
  // same id and start: a hint dismissed in the evening stays dismissed in the morning
  assert.equal(morning[0].since, evening[0].since);
  assert.deepEqual(at(5, 10), []);
  // hidden kinds do not cause hints
  const onlyRest = groupByDay(parseIcs(SAMPLE), ['bio']);
  assert.match(wasteHints(onlyRest, cfg, new Date(2026, 10, 4, 20))[0].message.format('de'), /: Restmülltonne – /);
  assert.deepEqual(wasteHints(onlyRest, cfg, new Date(2026, 10, 11, 20)), []);
});

test('sanitizeWaste converts webcal and rejects other schemes', () => {
  assert.equal(sanitizeWaste({ url: 'webcal://x.de/a.ics' }).url, 'https://x.de/a.ics');
  assert.equal(sanitizeWaste({ url: 'file:///etc/passwd' }).url, '');
  assert.equal(sanitizeWaste({ remindFrom: '25:00' }).remindFrom, '17:00');
  assert.equal(sanitizeWaste({ severity: 'alarm' }).severity, 'warning');
});

test('service fetches, caches and keeps the cache when the download fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homeapp-waste-'));
  let fail = false;
  const fetchImpl = async () => (fail ? { ok: false, status: 503 } : { ok: true, text: async () => SAMPLE });
  const now = () => new Date(2026, 10, 4, 18);
  const svc = new WasteService({ dataDir: dir, fetchImpl, now });
  let changes = 0;
  svc.on('change', () => changes++);
  svc.configure(cfg);
  await svc.refresh();
  assert.equal(svc.data().upcoming[0].date, '2026-11-05');
  assert.equal(svc.data().last, '2026-12-31');
  assert.equal(svc.hints().length, 1);
  assert.ok(changes > 0);
  assert.ok(fs.existsSync(path.join(dir, 'waste.json')));
  svc.stop();

  fail = true;
  const again = new WasteService({ dataDir: dir, fetchImpl, now });
  again.configure(cfg); // cache is fresh: no download
  await again.refresh(); // forced download fails
  assert.match(String(again.data().error), /HTTP 503/);
  assert.equal(again.data().upcoming.length > 0, true);
  again.stop();

  // another address: the cached dates of the old one are not used
  const other = new WasteService({ dataDir: dir, fetchImpl, now });
  other.refresh = async () => {};
  other.configure({ ...cfg, url: 'https://example.org/other' });
  assert.deepEqual(other.data().upcoming, []);
  other.stop();
});

test('uploaded calendar: pending until saved, replaces every date, switching to the address deletes it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homeapp-waste-'));
  const now = () => new Date(2026, 10, 4, 18);
  const svc = new WasteService({ dataDir: dir, fetchImpl: async () => ({ ok: true, text: async () => SAMPLE }), now });
  const exists = (name) => fs.existsSync(path.join(dir, name));
  svc.configure(cfg);
  await svc.refresh();
  assert.equal(svc.data().upcoming[0].date, '2026-11-05');

  const own = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART;VALUE=DATE:20261110', 'SUMMARY:Papiertonne', 'END:VEVENT', 'END:VCALENDAR'].join(
    '\r\n',
  );
  const upload = svc.importFile({ name: 'abfuhr.ics', content: own });
  assert.equal(upload.count, 1);
  assert.equal(upload.file.name, 'abfuhr.ics');
  assert.equal(svc.data().upcoming[0].date, '2026-11-05', 'an upload changes nothing before the settings are saved');

  const fileCfg = { ...cfg, source: 'file', file: upload.file };
  svc.configure(fileCfg);
  assert.deepEqual(
    svc.data().upcoming.map((d) => d.date),
    ['2026-11-10'],
    'the file replaces every downloaded date',
  );
  assert.equal(svc.data().source, 'file');
  assert.ok(exists('waste-import.json') && !exists('waste-import.pending.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'waste.json'), 'utf8')).events, [], 'the downloaded dates are gone');

  // after a restart the stored file is used again
  const restarted = new WasteService({ dataDir: dir, fetchImpl: async () => ({ ok: true, text: async () => SAMPLE }), now });
  restarted.configure(fileCfg);
  assert.equal(restarted.data().upcoming[0].date, '2026-11-10');
  restarted.stop();

  // a new upload replaces the file completely once saved
  const second = svc.importFile({ name: 'neu.ics', content: SAMPLE });
  assert.ok(second.file.importedAt > upload.file.importedAt);
  svc.configure({ ...cfg, source: 'file', file: second.file });
  assert.equal(svc.data().upcoming[0].date, '2026-11-05');
  assert.ok(!svc.data().upcoming.some((d) => d.items.some((i) => i.summary === 'Papiertonne')));

  // back to the address: the imported calendar is deleted, the address is downloaded again
  svc.configure(cfg);
  assert.ok(!exists('waste-import.json'));
  assert.equal(sanitizeWaste({ ...cfg, file: second.file }).file, null);
  await svc.refresh();
  assert.equal(svc.data().source, 'url');
  assert.equal(svc.data().upcoming[0].date, '2026-11-05');

  // a file the settings name but that is gone is reported
  svc.configure({ ...cfg, source: 'file', file: upload.file });
  assert.deepEqual(svc.data().upcoming, []);
  assert.equal(svc.data().error?.key, 'waste.importMissing');
  svc.stop();
});

test('unusable uploads are refused with a reason', () => {
  const svc = new WasteService();
  assert.throws(
    () => svc.importFile({ name: 'x.ics', content: '<html>' }),
    (err) => err.status === 400 && /iCalendar/.test(err.message),
  );
  assert.throws(() => svc.importFile({ name: 'x.ics', content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' }), /no collection dates/);
  assert.throws(() => svc.importFile({ name: 'x.ics', content: `BEGIN:VCALENDAR${' '.repeat(900_001)}` }), /too large/);
  assert.equal(svc.importFile({ content: SAMPLE }).file.name, 'calendar.ics');
  svc.stop();
});

test('ICS edge cases: escaped backslash, monthly rules on the 31st, old rules reach the present', () => {
  const ev = (lines) => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  assert.equal(parseIcs(ev(['DTSTART;VALUE=DATE:20260105', 'SUMMARY:A\\\\nB\\nC']))[0].summary, 'A\\nB\nC');
  const monthly = parseIcs(ev(['DTSTART;VALUE=DATE:20260131', 'RRULE:FREQ=MONTHLY;COUNT=3', 'SUMMARY:M']), { until: '2026-12-31' });
  assert.deepEqual(
    monthly.map((e) => e.date),
    ['2026-01-31', '2026-03-31', '2026-05-31'],
  );
  const weekly = parseIcs(ev(['DTSTART;VALUE=DATE:20150105', 'RRULE:FREQ=WEEKLY', 'SUMMARY:W']), { until: '2026-12-31' });
  assert.ok(weekly.some((e) => e.date >= '2026-12-01'));
});

test('a download finishing after stop() schedules nothing', async () => {
  let release;
  const fetchImpl = () => new Promise((r) => (release = () => r(new Response(SAMPLE))));
  const svc = new WasteService({ fetchImpl });
  svc.configure(cfg);
  const running = svc.refresh(); // shares the download started by configure()
  svc.stop();
  release();
  await running;
  assert.equal(svc.timer, null);
});

test('disabled service and demo calendar', () => {
  const svc = new WasteService({ now: () => new Date(2026, 10, 2, 18) });
  svc.configure({ enabled: false });
  assert.deepEqual(svc.hints(), []);
  svc.configure({ enabled: true }, { demo: true });
  assert.equal(svc.data().demo, true);
  assert.equal(svc.hints()[0].id, 'waste:2026-11-03');
  svc.stop();
});

test('previewWaste summarises a calendar', async () => {
  const p = await previewWaste('webcal://example.org/x', {
    fetchImpl: async () => ({ ok: true, text: async () => SAMPLE }),
    now: new Date(2026, 10, 20),
  });
  assert.equal(p.url, 'https://example.org/x');
  assert.equal(p.count, 15);
  assert.equal(p.kinds.length, 4);
  assert.equal(p.next[0].date, '2026-11-26');
  await assert.rejects(previewWaste('ftp://x'), /http/);
  await assert.rejects(
    previewWaste('https://x', { fetchImpl: async () => ({ ok: true, text: async () => '<html>' }) }),
    /not an iCalendar/,
  );
});

test('hints are worded in the language of the receiver, the calendar names stay as they are', () => {
  const [hint] = wasteHints(groupByDay(parseIcs(SAMPLE)), cfg, new Date(2026, 10, 4, 18));
  assert.equal(hint.name.format('en'), 'Waste collection');
  assert.equal(hint.name.format('de'), 'Müllabfuhr');
  assert.equal(hint.message.format('en'), 'Collected tomorrow: Biotonne and Restmülltonne – please put them out');
  assert.equal(hint.message.format('de'), 'Morgen wird abgeholt: Biotonne und Restmülltonne – bitte rausstellen');
  assert.match(JSON.stringify(hint), /"message":"Morgen wird abgeholt/);
});

test('the demo calendar follows the server language and its kinds are recognised in both', () => {
  const before = getServerLocale();
  try {
    for (const locale of ['de', 'en']) {
      setServerLocale(locale);
      const events = demoWasteEvents(new Date(2026, 10, 2));
      assert.equal(events.length, 10 + 5 + 3 + 2);
      assert.deepEqual(new Set(events.map((e) => wasteKind(e.summary).key)), new Set(['bio', 'rest', 'paper', 'yellow']), locale);
    }
    assert.equal(demoWasteEvents(new Date(2026, 10, 2))[0].summary, 'Organic waste bin');
  } finally {
    setServerLocale(before);
  }
});
