import type {
  BuiltinReferenceStatus,
  FormattingProfileJson,
} from '../../shared/schemas';
import { analyzeFormattingStyleWithGemini } from '../ai/formattingAnalyzer';
import { GeminiConfigurationError } from '../ai/geminiClient';
import { parseDocumentBuffer } from '../parsers/documentParser';

export interface BuiltinReferenceDoc {
  index: number;
  label: string;
  docId: string;
  shareUrl: string;
}

// Hard-coded allowlist of the ten formatting reference Google Docs from PROJECT.md §4.
// Only these known document IDs may ever be fetched by the built-in reference importer.
export const BUILTIN_FORMATTING_REFERENCES: readonly BuiltinReferenceDoc[] = [
  {
    index: 1,
    label: 'Reference 1',
    docId: '1NXptjIfldoHJs4anU2A-w8CD_LQiou86NmxA3SGEUTc',
    shareUrl: 'https://docs.google.com/document/d/1NXptjIfldoHJs4anU2A-w8CD_LQiou86NmxA3SGEUTc/edit?usp=sharing',
  },
  {
    index: 2,
    label: 'Reference 2',
    docId: '102PRUXBf3t7SXlYhkVmXsdtRabZTfNPG3bB8F4ys_MA',
    shareUrl: 'https://docs.google.com/document/d/102PRUXBf3t7SXlYhkVmXsdtRabZTfNPG3bB8F4ys_MA/edit?usp=sharing',
  },
  {
    index: 3,
    label: 'Reference 3',
    docId: '1ogvXAe34DoG7nZ--9fvMvVvmTjHXJqPC7RZ1mydWPbw',
    shareUrl: 'https://docs.google.com/document/d/1ogvXAe34DoG7nZ--9fvMvVvmTjHXJqPC7RZ1mydWPbw/edit?usp=sharing',
  },
  {
    index: 4,
    label: 'Reference 4',
    docId: '16Dopu_YMbjIFitCFYTRlspfCx9M2QnXQ9vwyxug0h3Y',
    shareUrl: 'https://docs.google.com/document/d/16Dopu_YMbjIFitCFYTRlspfCx9M2QnXQ9vwyxug0h3Y/edit?usp=sharing',
  },
  {
    index: 5,
    label: 'Reference 5',
    docId: '16fnrQaLbjsP3zdOYLHYqVP6toW20zXA6Q-JfN6XP9Bc',
    shareUrl: 'https://docs.google.com/document/d/16fnrQaLbjsP3zdOYLHYqVP6toW20zXA6Q-JfN6XP9Bc/edit?usp=sharing',
  },
  {
    index: 6,
    label: 'Reference 6',
    docId: '1xq7k93t1YMhgfho6qMa3yQngJWW8-4eWzQbUwcg7E_E',
    shareUrl: 'https://docs.google.com/document/d/1xq7k93t1YMhgfho6qMa3yQngJWW8-4eWzQbUwcg7E_E/edit?usp=sharing',
  },
  {
    index: 7,
    label: 'Reference 7',
    docId: '1KeCzT89TSf5PTn8Gmcj1WdgerpnvYYH4bo5y5v0-M6E',
    shareUrl: 'https://docs.google.com/document/d/1KeCzT89TSf5PTn8Gmcj1WdgerpnvYYH4bo5y5v0-M6E/edit?usp=sharing',
  },
  {
    index: 8,
    label: 'Reference 8',
    docId: '1-oW4Pt0B__8NF4cukqjTpMz-2LVODugSKo5ugDEL_as',
    shareUrl: 'https://docs.google.com/document/d/1-oW4Pt0B__8NF4cukqjTpMz-2LVODugSKo5ugDEL_as/edit?usp=sharing',
  },
  {
    index: 9,
    label: 'Reference 9',
    docId: '1wmSIS0dTLogKr2iVCiIfPYGkFaYOH7cnAkTpPcOcg1g',
    shareUrl: 'https://docs.google.com/document/d/1wmSIS0dTLogKr2iVCiIfPYGkFaYOH7cnAkTpPcOcg1g/edit?usp=sharing',
  },
  {
    index: 10,
    label: 'Reference 10',
    docId: '1Kuu1JjbUhc1UVnchbgFe48frVknPjvjaISeU5yACBXw',
    shareUrl: 'https://docs.google.com/document/d/1Kuu1JjbUhc1UVnchbgFe48frVknPjvjaISeU5yACBXw/edit?usp=sharing',
  },
];

const MAX_REFERENCE_DOWNLOAD_BYTES = 30 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 4;
const FETCH_TIMEOUT_MS = 12_000;

export function isAllowedGoogleDocsHost(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (host === 'docs.google.com') {
    return /^\/document\/d\/[a-zA-Z0-9_-]+\/export$/.test(parsed.pathname);
  }
  if (/^[a-z0-9-]+\.googleusercontent\.com$/.test(host)) {
    return true;
  }
  return false;
}

export function buildBuiltinExportUrl(docId: string): string {
  const known = BUILTIN_FORMATTING_REFERENCES.find((item) => item.docId === docId);
  if (!known) {
    throw new Error('Document ID is not in the allowlisted built-in formatting references.');
  }
  return `https://docs.google.com/document/d/${known.docId}/export?format=docx`;
}

async function fetchAllowlistedDocx(docId: string): Promise<{
  ok: true;
  buffer: Buffer;
} | {
  ok: false;
  status: 'inaccessible';
  detail: string;
}> {
  let currentUrl = buildBuiltinExportUrl(docId);

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (!isAllowedGoogleDocsHost(currentUrl)) {
      return {
        ok: false,
        status: 'inaccessible',
        detail: 'Blocked redirect outside allowlisted Google Docs export hosts.',
      };
    }

    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': 'FolioNote-ReferenceImporter/1.0',
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return {
          ok: false,
          status: 'inaccessible',
          detail: `Google Docs returned redirect (${response.status}) without a target location.`,
        };
      }
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedGoogleDocsHost(nextUrl)) {
        return {
          ok: false,
          status: 'inaccessible',
          detail: 'Document requires interactive sign-in or redirected outside Google Docs export.',
        };
      }
      currentUrl = nextUrl;
      continue;
    }

    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return {
        ok: false,
        status: 'inaccessible',
        detail: `Document restricted or unavailable (HTTP ${response.status}). Share as viewable or upload manually.`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: 'inaccessible',
        detail: `Google Docs export returned HTTP ${response.status}.`,
      };
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader && Number(contentLengthHeader) > MAX_REFERENCE_DOWNLOAD_BYTES) {
      return {
        ok: false,
        status: 'inaccessible',
        detail: 'Exported reference exceeds the 30 MB reference limit.',
      };
    }

    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength > MAX_REFERENCE_DOWNLOAD_BYTES) {
      return {
        ok: false,
        status: 'inaccessible',
        detail: 'Exported reference exceeded the 30 MB reference limit.',
      };
    }

    return { ok: true, buffer: Buffer.from(arrayBuf) };
  }

  return {
    ok: false,
    status: 'inaccessible',
    detail: 'Exceeded maximum redirect hops while retrieving reference document.',
  };
}

export interface BuiltinImportResult {
  statuses: BuiltinReferenceStatus[];
  importedCount: number;
  inaccessibleCount: number;
  failedParseCount: number;
  geminiAnalyzed: boolean;
  analysisMessage: string;
  profileJson: FormattingProfileJson;
}

export const DEFAULT_STUDY_NOTES_TYPOGRAPHY_RULE =
  'Strictly use Century Gothic font: 14pt for headers, 12pt for terms, and 11pt for descriptions';

export const DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE =
  'Exhaustive coverage: preserve 100% of sections, subsections, tables, rows, lists, examples, reminders, and every term with its full meaning and examples';

export const DEFAULT_STUDY_NOTES_BOLD_KEYWORDS_RULE =
  'Strictly bold core memorization keywords inside concise, clutter-free descriptions for rapid recall';

export const DEFAULT_STUDY_NOTES_DEFINITIONS_STYLE =
  'Every term at 12pt bold followed by its complete 11pt meaning, examples, and bolded recall keywords — never list bare term names without explanations';

export const DEFAULT_STUDY_NOTES_TABLES_STYLE =
  'Preserve all comparison, mapping, and factor tables intact with every row and **bolded** key phrases inside cells';

export function applyDefaultStudyNotesRules(profile: FormattingProfileJson): FormattingProfileJson {
  const coreRules = [
    DEFAULT_STUDY_NOTES_TYPOGRAPHY_RULE,
    DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE,
    DEFAULT_STUDY_NOTES_BOLD_KEYWORDS_RULE,
  ];
  const coreSet = new Set(coreRules);
  const mergedRules = [
    ...coreRules,
    ...profile.formattingRules.filter((r) => !coreSet.has(r)),
  ].slice(0, 15);

  const rawTables = (profile.tables ?? '').trim();
  const normalizedTables =
    !rawTables ||
    /^(none|not used|no tables|rare|minimal|avoid|unverified)/i.test(rawTables)
      ? DEFAULT_STUDY_NOTES_TABLES_STYLE
      : `${rawTables.replace(/\.+$/, '')}; ${DEFAULT_STUDY_NOTES_TABLES_STYLE}`.slice(0, 200);

  return {
    ...profile,
    name: 'Default Study Notes',
    definitions: DEFAULT_STUDY_NOTES_DEFINITIONS_STYLE,
    examples: true,
    tables: normalizedTables,
    formattingRules: mergedRules,
  };
}

export function createPendingBuiltinProfileJson(detailNote: string): FormattingProfileJson {
  return applyDefaultStudyNotesRules({
    name: 'Default Study Notes',
    headingHierarchy: ['Title', 'Main Topic', 'Subtopic'],
    organization: detailNote,
    definitions: DEFAULT_STUDY_NOTES_DEFINITIONS_STYLE,
    lists: ['bulleted'],
    examples: true,
    tables: DEFAULT_STUDY_NOTES_TABLES_STYLE,
    summarySection: true,
    tone: 'clear, student-friendly, academically accurate',
    formattingRules: [
      DEFAULT_STUDY_NOTES_TYPOGRAPHY_RULE,
      DEFAULT_STUDY_NOTES_EXHAUSTIVE_RULE,
      DEFAULT_STUDY_NOTES_BOLD_KEYWORDS_RULE,
      'Do not fabricate formatting traits from unanalyzed documents',
      'Inspect or run built-in reference import when online and GEMINI_API_KEY is configured',
    ],
  });
}

export async function runBuiltinReferenceImport(): Promise<BuiltinImportResult> {
  const statuses: BuiltinReferenceStatus[] = [];
  const importedSamples: Array<{ fileName: string; extractedText: string; headings: number; tables: number; lists: number }> = [];

  for (const ref of BUILTIN_FORMATTING_REFERENCES) {
    try {
      const fetched = await fetchAllowlistedDocx(ref.docId);
      if (!fetched.ok) {
        statuses.push({
          index: ref.index,
          docId: ref.docId,
          label: ref.label,
          url: ref.shareUrl,
          status: 'inaccessible',
          detail: fetched.detail,
        });
        continue;
      }

      try {
        const parsed = await parseDocumentBuffer({
          buffer: fetched.buffer,
          fileName: `${ref.label.toLowerCase().replace(/\s+/g, '-')}.docx`,
        });

        statuses.push({
          index: ref.index,
          docId: ref.docId,
          label: ref.label,
          url: ref.shareUrl,
          status: 'imported',
          detail: `Parsed ${parsed.stats.chars.toLocaleString()} chars · ${parsed.stats.headings} headings · ${parsed.stats.tables} tables`,
          charCount: parsed.stats.chars,
          headingCount: parsed.stats.headings,
        });

        if (parsed.text) {
          importedSamples.push({
            fileName: `${ref.label}.docx`,
            extractedText: parsed.text,
            headings: parsed.stats.headings,
            tables: parsed.stats.tables,
            lists: parsed.stats.lists,
          });
        }
      } catch (parseErr) {
        statuses.push({
          index: ref.index,
          docId: ref.docId,
          label: ref.label,
          url: ref.shareUrl,
          status: 'failed to parse',
          detail: parseErr instanceof Error ? parseErr.message : 'DOCX parsing failed.',
        });
      }
    } catch (netErr) {
      statuses.push({
        index: ref.index,
        docId: ref.docId,
        label: ref.label,
        url: ref.shareUrl,
        status: 'inaccessible',
        detail: netErr instanceof Error ? netErr.message : 'Network error retrieving Google Doc.',
      });
    }
  }

  const importedCount = statuses.filter((s) => s.status === 'imported').length;
  const inaccessibleCount = statuses.filter((s) => s.status === 'inaccessible').length;
  const failedParseCount = statuses.filter((s) => s.status === 'failed to parse').length;

  if (importedSamples.length === 0) {
    return {
      statuses,
      importedCount,
      inaccessibleCount,
      failedParseCount,
      geminiAnalyzed: false,
      analysisMessage:
        'None of the 10 Google Docs could be imported or parsed. Make sure the documents are shared cleanly or upload them as a custom profile.',
      profileJson: createPendingBuiltinProfileJson(
        'No built-in reference documents could be imported yet.'
      ),
    };
  }

  const scopeNote =
    importedCount === BUILTIN_FORMATTING_REFERENCES.length
      ? 'Derived from all 10 imported built-in reference documents.'
      : `Derived strictly from the ${importedCount} of 10 accessible reference documents (${inaccessibleCount} inaccessible, ${failedParseCount} failed to parse).`;

  try {
    const aiProfile = await analyzeFormattingStyleWithGemini({
      profileName: 'Default Study Notes',
      samples: importedSamples.map((s) => ({
        fileName: s.fileName,
        extractedText: s.extractedText,
      })),
      includeExamples: true,
      includeSummary: true,
      referenceNote: scopeNote,
    });

    const enrichedProfile = applyDefaultStudyNotesRules(aiProfile);

    return {
      statuses,
      importedCount,
      inaccessibleCount,
      failedParseCount,
      geminiAnalyzed: true,
      analysisMessage: scopeNote,
      profileJson: enrichedProfile,
    };
  } catch (error) {
    // Never invent fake Gemini style analysis when GEMINI_API_KEY is missing or upstream fails;
    // preserve exact structural counts measured from the parsed documents honestly.
    const totalHeadings = importedSamples.reduce((sum, s) => sum + s.headings, 0);
    const totalTables = importedSamples.reduce((sum, s) => sum + s.tables, 0);
    const totalLists = importedSamples.reduce((sum, s) => sum + s.lists, 0);

    const geminiErrMsg =
      error instanceof Error ? error.message.replace(/\.+$/, '') : 'Unknown error';
    const detail =
      error instanceof GeminiConfigurationError
        ? `${importedCount}/10 documents imported and structurally parsed (${totalHeadings} headings, ${totalLists} list items, ${totalTables} tables measured). Add GEMINI_API_KEY in Settings > Secrets and click Refresh to run Gemini style synthesis.`
        : `${importedCount}/10 documents imported and parsed; Gemini style synthesis could not complete (${geminiErrMsg}).`;

    return {
      statuses,
      importedCount,
      inaccessibleCount,
      failedParseCount,
      geminiAnalyzed: false,
      analysisMessage: detail,
      profileJson: createPendingBuiltinProfileJson(detail),
    };
  }
}
