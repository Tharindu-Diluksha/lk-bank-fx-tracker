// Turns run-summary.json into GitHub issues. GitHub emails the repo owner about
// new issues and comments that @mention them, so this costs nothing.
//   - "Scrape failed" issue (label scrape-failure): opened on the first failure,
//     commented on while it keeps failing, closed automatically once a run succeeds.
//   - "Rate target reached" issue per rate (label rate-alert:<key>): opened once;
//     close it yourself to be alerted again next time.
import fs from 'node:fs/promises';

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const owner = process.env.GITHUB_REPOSITORY_OWNER;
const runUrl = `${process.env.GITHUB_SERVER_URL}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`;
const pagesUrl = process.env.PAGES_URL || '';

async function gh(method, url, body) {
  const res = await fetch(`https://api.github.com/repos/${repo}${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function openIssue(label) {
  const list = await gh('GET', `/issues?state=open&labels=${encodeURIComponent(label)}&per_page=1`);
  return list[0] || null;
}

async function ensureLabel(name, color) {
  try {
    await gh('POST', '/labels', { name, color });
  } catch (err) {
    if (!String(err.message).includes('422')) throw err; // 422 = already exists
  }
}

async function main() {
  let summary;
  try {
    summary = JSON.parse(await fs.readFile('run-summary.json', 'utf8'));
  } catch {
    summary = { failures: ['The update script did not write a summary (it may have crashed before starting).'], targetHits: [] };
  }

  // Failures
  await ensureLabel('scrape-failure', 'd73a4a');
  const failIssue = await openIssue('scrape-failure');
  if (summary.failures?.length && process.env.QUIET_FAILURES) {
    console.log('Failure noted; the next run retries and alerts if it still fails.');
  } else if (summary.failures?.length) {
    const body = [
      `@${owner} the daily rate scrape had a problem on ${summary.date || 'today'}.`,
      '',
      ...summary.failures.map((f) => `- ${f}`),
      '',
      `Run log: ${runUrl}`,
      'A second run later in the day may fix it. This issue closes by itself after the next successful run.',
    ].join('\n');
    if (failIssue) await gh('POST', `/issues/${failIssue.number}/comments`, { body });
    else await gh('POST', '/issues', { title: 'Exchange rate scrape failed', body, labels: ['scrape-failure'] });
  } else if (failIssue) {
    await gh('POST', `/issues/${failIssue.number}/comments`, { body: `Scrape worked again on ${summary.date}. Closing.` });
    await gh('PATCH', `/issues/${failIssue.number}`, { state: 'closed' });
  }

  // Rate targets
  for (const hit of summary.targetHits || []) {
    const label = `rate-alert:${hit.key}`;
    await ensureLabel(label, '0e8a16');
    if (await openIssue(label)) continue; // already alerted; close the issue to re-arm
    const body = [
      `@${owner} ${hit.label} is **${hit.value}** on ${summary.date}, at or above your target of ${hit.target}.`,
      '',
      `Bank page date: ${hit.published || 'not shown'}`,
      pagesUrl ? `Dashboard: ${pagesUrl}` : '',
      '',
      'Close this issue to be alerted again the next time the rate reaches the target. Change the target in config/alerts.json.',
    ].join('\n');
    await gh('POST', '/issues', { title: `${hit.label} reached ${hit.value} (target ${hit.target})`, body, labels: [label] });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
