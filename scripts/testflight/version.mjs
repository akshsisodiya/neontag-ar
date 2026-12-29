#!/usr/bin/env node
// Version of an iPhone build: the version line of the Android app (`1.0`) and the number of the workflow run as build number
// (ADR-0047). Writes step outputs. Needs no secrets.
import { readFileSync } from 'node:fs';
import { need, runMain, setOutputs } from '../release/cli.mjs';
import { readVersionLine } from '../release/contract.mjs';

export function iosVersion(gradleProperties, runNumber) {
  if (!/^[1-9]\d{0,8}$/.test(runNumber)) throw new Error(`"${runNumber}" is not the number of a workflow run`);
  return { version: readVersionLine(gradleProperties), build: Number(runNumber) };
}

async function main() {
  const gradle = readFileSync(new URL('../../mobile/android/gradle.properties', import.meta.url), 'utf8');
  setOutputs(iosVersion(gradle, need(process.env, 'GITHUB_RUN_NUMBER')));
}

runMain(import.meta.url, main, 'TestFlight');
