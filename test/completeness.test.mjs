import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { analyzeDocumentCompleteness, extractDocxText } from '../src/completeness.mjs';

const execFileAsync = promisify(execFile);

const source = `# Client onboarding plan

## Objective
Move the approved customer from signature to kickoff within five business days.

## Required inputs
- Signed statement of work
- Billing contact and purchase order
- Technical owner and security contact`;

const completeOutput = `Client onboarding plan
Objective
Move the approved customer from signature to kickoff within five business days.
Required inputs
Signed statement of work
Billing contact and purchase order
Technical owner and security contact`;

async function makeDocx(paragraphs) {
  const xmlParagraphs = paragraphs.map((paragraph) => `<w:p><w:r><w:t>${paragraph}</w:t></w:r></w:p>`).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${xmlParagraphs}</w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array' });
}

test('complete plain text matches Markdown source', () => {
  const result = analyzeDocumentCompleteness(source, completeOutput);
  assert.equal(result.coverage, 100);
  assert.equal(result.missingCount, 0);
  assert.equal(result.partialCount, 0);
});

test('missing source section is reported', () => {
  const result = analyzeDocumentCompleteness(`${source}\n\n## First-week actions\nCreate the workspace and schedule kickoff.`, completeOutput);
  assert.equal(result.missingCount, 2);
  assert.ok(result.blocks.some((block) => block.source.includes('Create the workspace') && block.status === 'missing'));
});

test('edited source is marked for review', () => {
  const result = analyzeDocumentCompleteness(
    'The customer completes kickoff with named owners, dates, and no unresolved access blocker.',
    'The customer completes kickoff with named owners and dates, with one unresolved access blocker.',
  );
  assert.equal(result.partialCount, 1);
  assert.ok(result.coverage >= 55 && result.coverage < 84);
});

test('DOCX body paragraphs are extracted locally', async () => {
  const docx = await makeDocx(['Client onboarding plan', 'Every reviewed paragraph is present.']);
  assert.equal(await extractDocxText(docx), 'Client onboarding plan\nEvery reviewed paragraph is present.');
});

test('empty source produces an empty result', () => {
  const result = analyzeDocumentCompleteness('', 'Some output');
  assert.equal(result.coverage, 0);
  assert.deepEqual(result.blocks, []);
});

test('command exits successfully when every source block is present', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'docx-completeness-'));
  try {
    const sourcePath = join(directory, 'source.md');
    const docxPath = join(directory, 'complete.docx');
    await writeFile(sourcePath, source);
    await writeFile(docxPath, await makeDocx(completeOutput.split('\n')));
    const { stdout } = await execFileAsync(process.execPath, ['bin/check-docx.mjs', '--source', sourcePath, '--docx', docxPath]);
    assert.match(stdout, /Coverage estimate: 100%/);
    assert.match(stdout, /Every compared source block was found/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('command exits with one and identifies missing passages', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'docx-completeness-'));
  try {
    const sourcePath = join(directory, 'source.md');
    const docxPath = join(directory, 'incomplete.docx');
    await writeFile(sourcePath, `${source}\n\n## First-week actions\nCreate the workspace and schedule kickoff.`);
    await writeFile(docxPath, await makeDocx(completeOutput.split('\n')));
    await assert.rejects(
      execFileAsync(process.execPath, ['bin/check-docx.mjs', '--source', sourcePath, '--docx', docxPath]),
      (error) => error.code === 1 && /Passages to inspect in Word/.test(error.stdout) && /Create the workspace/.test(error.stdout),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
