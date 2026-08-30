#!/usr/bin/env node

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { analyzeDocumentCompleteness, extractDocxText } from '../src/completeness.mjs';

function usage() {
  return `Usage: check-docx --source <draft.md|draft.txt> --docx <export.docx> [--json]

Exit codes:
  0  Every compared source block was found
  1  One or more blocks are missing or require review
  2  Invalid arguments or unreadable input`;
}

function parseArguments(args) {
  const parsed = { source: '', docx: '', json: false };
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') parsed.json = true;
    else if (argument === '--source') parsed.source = args[++index] || '';
    else if (argument === '--docx') parsed.docx = args[++index] || '';
    else if (argument === '--help' || argument === '-h') return { ...parsed, help: true };
    else throw new Error(`Unknown argument: ${argument}`);
  }
  return parsed;
}

try {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    process.exitCode = 0;
  } else {
    if (!options.source || !options.docx) throw new Error('Both --source and --docx are required.');
    if (!/\.docx$/i.test(options.docx)) throw new Error('The --docx file must end in .docx.');
    const source = await readFile(resolve(options.source), 'utf8');
    const docx = await readFile(resolve(options.docx));
    const output = await extractDocxText(docx);
    const result = analyzeDocumentCompleteness(source, output);
    if (!result.blocks.length) throw new Error('The source does not contain enough readable text to compare.');

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Coverage estimate: ${result.coverage}%`);
      console.log(`Found: ${result.presentCount} | Review: ${result.partialCount} | Not found: ${result.missingCount}`);
      const atRisk = result.blocks.filter((block) => block.status !== 'present');
      if (atRisk.length) {
        console.log('\nPassages to inspect in Word:');
        for (const block of atRisk.slice(0, 40)) console.log(`- [${block.status}, ${block.score}% match] ${block.source}`);
        if (atRisk.length > 40) console.log(`- ${atRisk.length - 40} additional passages not shown`);
      } else {
        console.log('\nEvery compared source block was found. Complete a final visual and factual review in Word.');
      }
    }
    process.exitCode = result.missingCount || result.partialCount ? 1 : 0;
  }
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : 'The comparison failed.'}`);
  console.error(usage());
  process.exitCode = 2;
}
