#!/usr/bin/env node
// First step of a TestFlight run: branch, secrets, key, app and build number, before half an hour of building. Changes nothing.
import { addSummary, need, runMain } from '../release/cli.mjs';
import { PACKAGE_ID } from '../release/contract.mjs';
import { API, AppStoreConnect, readSecrets } from './appstore.mjs';

async function main() {
  const env = process.env;
  if (env.GITHUB_REF !== 'refs/heads/main') throw new Error('TestFlight builds are made from the branch main only. Start the workflow again and choose main.');
  const build = Number(need(env, 'BUILD'));
  const connect = new AppStoreConnect(readSecrets(env), env.APP_STORE_CONNECT_API ?? API);
  const highest = await connect.highestBuild(await connect.appId(PACKAGE_ID));
  if (build <= highest) {
    throw new Error(`Build ${build} is not higher than build ${highest}, which Apple already has. Do not re-run an old run: start a new one with "Run workflow".`);
  }
  console.log(`Key and app are fine. Highest build at Apple: ${highest || 'none'}; this one: ${build}.`);
  addSummary(`**Version ${need(env, 'VERSION')}, build ${build}** (${env.UPLOAD === 'true' ? 'will be sent to TestFlight' : 'trial run, nothing is sent to TestFlight'})`);
}

runMain(import.meta.url, main, 'TestFlight');
