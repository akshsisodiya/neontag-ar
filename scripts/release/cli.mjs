// Small helpers of the command-line scripts in this folder.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Runs `main` when the file was started directly, and ends with a message GitHub shows on the run's page. */
export function runMain(url, main, title = 'Release') {
  if (!process.argv[1] || pathToFileURL(process.argv[1]).href !== url) return;
  main().catch((e) => {
    // Workflow commands end at a line break; %, CR and LF have to be written like this.
    const text = String(e?.message ?? e).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.error(process.env.GITHUB_ACTIONS ? `::error title=${title}::${text}` : `Error: ${e?.message ?? e}`);
    process.exitCode = 1;
  });
}

/** Step outputs for the workflow; printed too. */
export function setOutputs(values, file = process.env.GITHUB_OUTPUT) {
  for (const [name, value] of Object.entries(values)) {
    const text = String(value);
    if (/[\r\n]/.test(text)) throw new Error(`Output ${name} has a line break`);
    console.log(`${name}=${text}`);
    if (file) appendFileSync(file, `${name}=${text}\n`);
  }
}

export function addSummary(markdown, file = process.env.GITHUB_STEP_SUMMARY) {
  if (file) appendFileSync(file, `${markdown}\n`);
}

export function need(env, name) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export function needCommit(env, name) {
  const value = need(env, name);
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error(`${name} is not a full commit id`);
  return value;
}
