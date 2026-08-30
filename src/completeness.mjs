import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

const MAX_BLOCKS = 500;
const MAX_SOURCE_CHARACTERS = 150_000;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_DOCUMENT_XML_BYTES = 6 * 1024 * 1024;

function normalizeText(value) {
  return value
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+[.)])\s+/u, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[*_~`|]/g, ' ')
    .replace(/[^\p{L}\p{N}'"%$+/.:-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function sourceBlocks(source) {
  return source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^```/.test(line))
    .map((line) => ({ raw: line, normalized: normalizeText(line) }))
    .filter((line) => line.normalized.length >= 4)
    .slice(0, MAX_BLOCKS);
}

function tokens(value) {
  return value.match(/[\p{L}\p{N}]+(?:['.-][\p{L}\p{N}]+)*/gu) || [];
}

function multisetRecall(source, candidate) {
  if (!source.length) return 0;
  const counts = new Map();
  for (const token of candidate) counts.set(token, (counts.get(token) || 0) + 1);
  let matched = 0;
  for (const token of source) {
    const remaining = counts.get(token) || 0;
    if (remaining > 0) {
      matched += 1;
      counts.set(token, remaining - 1);
    }
  }
  return matched / source.length;
}

function bigrams(input) {
  if (input.length < 2) return input;
  return input.slice(0, -1).map((token, index) => `${token}\u0000${input[index + 1]}`);
}

function similarity(source, candidate) {
  if (!source || !candidate) return 0;
  if (candidate.includes(source)) return 1;
  const sourceTokens = tokens(source);
  const candidateTokens = tokens(candidate);
  if (!sourceTokens.length || !candidateTokens.length) return 0;
  const tokenRecall = multisetRecall(sourceTokens, candidateTokens);
  const bigramRecall = multisetRecall(bigrams(sourceTokens), bigrams(candidateTokens));
  return (tokenRecall * 0.55) + (bigramRecall * 0.45);
}

function classify(score, source) {
  const tokenCount = tokens(source).length;
  if (score === 1 || (tokenCount >= 5 && score >= 0.84)) return 'present';
  if (tokenCount >= 4 && score >= 0.55) return 'partial';
  return 'missing';
}

export function analyzeDocumentCompleteness(source, output) {
  if (source.length > MAX_SOURCE_CHARACTERS) throw new Error('The source is larger than 150,000 characters. Split it into smaller reviewed sections.');
  const sources = sourceBlocks(source);
  const outputLines = output.replace(/\r\n?/g, '\n').split('\n').map(normalizeText).filter(Boolean);
  const normalizedOutput = normalizeText(output);

  const blocks = sources.map((block, index) => {
    let score = normalizedOutput.includes(block.normalized) ? 1 : 0;
    if (score < 1) {
      for (const outputLine of outputLines) score = Math.max(score, similarity(block.normalized, outputLine));
    }
    const roundedScore = Math.round(score * 100);
    return { id: index + 1, source: block.raw, status: classify(score, block.normalized), score: roundedScore };
  });

  const sourceCharacters = sources.reduce((sum, block) => sum + block.normalized.length, 0);
  const matchedCharacters = blocks.reduce((sum, block, index) => sum + (sources[index].normalized.length * block.score / 100), 0);
  return {
    blocks,
    presentCount: blocks.filter((block) => block.status === 'present').length,
    partialCount: blocks.filter((block) => block.status === 'partial').length,
    missingCount: blocks.filter((block) => block.status === 'missing').length,
    coverage: sourceCharacters ? Math.round((matchedCharacters / sourceCharacters) * 100) : 0,
    sourceCharacters,
  };
}

export async function extractDocxText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('Choose a DOCX smaller than 12 MB.');
  const zip = await JSZip.loadAsync(bytes);
  const body = zip.file('word/document.xml');
  if (!body) throw new Error('The file does not contain a readable Word document body.');
  const uncompressedSize = body._data?.uncompressedSize || 0;
  if (uncompressedSize > MAX_DOCUMENT_XML_BYTES) throw new Error('The Word document body is too large to compare safely.');
  const xml = await body.async('string');
  if (xml.length > MAX_DOCUMENT_XML_BYTES) throw new Error('The Word document body is too large to compare safely.');
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.getElementsByTagName('parsererror').length) throw new Error('The Word document body is not valid XML.');
  const paragraphs = Array.from(parsed.getElementsByTagNameNS('*', 'p'))
    .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS('*', 't')).map((node) => node.textContent || '').join(''))
    .filter((paragraph) => paragraph.trim());
  if (!paragraphs.length) throw new Error('No readable body text was found in the Word document.');
  return paragraphs.join('\n');
}
