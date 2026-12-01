import { ThinkingLevel, Type, type GoogleGenAI } from '@google/genai';
import { isAllowedNoteImageUrl } from '../../shared/tiptapSanitizer';

export const MAX_TOPIC_IMAGES_PER_NOTE = 0; // Uncapped: resolve all relevant term/section images

export interface TopicImageRequest {
  targetKey?: string;
  sectionIndex: number;
  sectionHeading: string;
  sectionSummaryText: string;
  imageQuery: string;
  imageCaption?: string;
}

export interface ImageLookupCandidate {
  title: string;
  description: string;
  imageUrl: string;
  width: number;
  height: number;
  pageImageName: string;
}

export interface ResolvedTopicImage {
  targetKey?: string;
  sectionIndex: number;
  src: string;
  alt: string;
  caption?: string;
}

export type ResolveTopicImagesFn = (input: {
  noteTitle: string;
  subject?: string;
  requests: TopicImageRequest[];
  ai?: GoogleGenAI;
  model?: string;
}) => Promise<Map<number, ResolvedTopicImage>>;

export type ResolveTopicImagesByTargetFn = (input: {
  noteTitle: string;
  subject?: string;
  requests: TopicImageRequest[];
  ai?: GoogleGenAI;
  model?: string;
}) => Promise<Map<string, ResolvedTopicImage>>;

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'into',
  'what',
  'how',
  'used',
  'item',
  'type',
  'diagram',
  'photo',
  'image',
  'picture',
  'structure',
  'overview',
]);

const NOISE_DESCRIPTION_PATTERN =
  /\b(disambiguation|television series|tv series|episode|film|movie|album|song|band|video game|novel|comic|fictional|surname|given name|family name|metro station|railway station)\b/i;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !STOPWORDS.has(tok));
}

export function cleanWikimediaThumbnailUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.searchParams.delete('utm_source');
    parsed.searchParams.delete('utm_campaign');
    parsed.searchParams.delete('utm_content');
    const clean = parsed.toString();
    return isAllowedNoteImageUrl(clean) ? clean : null;
  } catch {
    return null;
  }
}

export function selectBestWikipediaCandidate(
  query: string,
  pages: Array<{
    title?: string;
    index?: number;
    description?: string;
    pageimage?: string;
    thumbnail?: { source?: string; width?: number; height?: number };
  }>
): ImageLookupCandidate | null {
  const queryTokens = tokenize(query);
  const queryLower = query.trim().toLowerCase();

  const ranked = pages
    .map((page) => {
      const title = typeof page.title === 'string' ? page.title.trim() : '';
      const description = typeof page.description === 'string' ? page.description.trim() : '';
      const pageImageName = typeof page.pageimage === 'string' ? page.pageimage.trim() : '';
      const rawSource = page.thumbnail?.source;
      const width = typeof page.thumbnail?.width === 'number' ? page.thumbnail.width : 0;
      const height = typeof page.thumbnail?.height === 'number' ? page.thumbnail.height : 0;

      if (!title || !rawSource || width < 180 || height < 140) return null;

      const cleanUrl = cleanWikimediaThumbnailUrl(rawSource);
      if (!cleanUrl) return null;

      if (NOISE_DESCRIPTION_PATTERN.test(description) && !NOISE_DESCRIPTION_PATTERN.test(queryLower)) {
        return null;
      }

      const targetTokens = new Set(tokenize(`${title} ${description} ${pageImageName}`));
      const overlapCount = queryTokens.filter((tok) => targetTokens.has(tok)).length;
      if (queryTokens.length > 0 && overlapCount === 0) {
        return null;
      }

      const exactTitleMatch = title.toLowerCase() === queryLower ? 50 : 0;
      const searchRankBoost = typeof page.index === 'number' ? Math.max(0, 10 - page.index * 2) : 0;
      const score = exactTitleMatch + overlapCount * 12 + searchRankBoost;

      return {
        score,
        candidate: {
          title,
          description,
          imageUrl: cleanUrl,
          width,
          height,
          pageImageName,
        } satisfies ImageLookupCandidate,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => b.score - a.score);

  return ranked[0]?.candidate ?? null;
}

async function fetchWikipediaCandidate(
  query: string,
  fetcher: typeof fetch = fetch
): Promise<ImageLookupCandidate | null> {
  const endpoint =
    `https://en.wikipedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=4` +
    `&prop=pageimages|description&piprop=thumbnail|name&pithumbsize=900&format=json`;

  const response = await fetcher(endpoint, {
    method: 'GET',
    signal: AbortSignal.timeout(5_000),
    headers: {
      'User-Agent': 'FolioNote/1.0 (educational-study-notes)',
      Accept: 'application/json',
    },
  });

  if (!response.ok) return null;

  const data = (await response.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          title?: string;
          index?: number;
          description?: string;
          pageimage?: string;
          thumbnail?: { source?: string; width?: number; height?: number };
        }
      >;
    };
  };

  const pages = Object.values(data.query?.pages ?? {});
  if (pages.length === 0) return null;
  return selectBestWikipediaCandidate(query, pages);
}

async function verifyImageReachable(
  imageUrl: string,
  fetcher: typeof fetch = fetch
): Promise<boolean> {
  if (!isAllowedNoteImageUrl(imageUrl)) return false;
  try {
    const res = await fetcher(imageUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(4_500),
      headers: {
        'User-Agent': 'FolioNote/1.0 (educational-study-notes)',
      },
    });
    if (!res.ok) return false;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    return contentType.startsWith('image/');
  } catch {
    return false;
  }
}

async function approveCandidatesWithGemini(input: {
  noteTitle: string;
  subject?: string;
  items: Array<{
    sectionIndex: number;
    sectionHeading: string;
    sectionSummaryText: string;
    imageQuery: string;
    candidate: ImageLookupCandidate;
  }>;
  ai: GoogleGenAI;
  model: string;
}): Promise<Set<number>> {
  if (input.items.length === 0) return new Set();

  try {
    const response = await input.ai.models.generateContent({
      model: input.model,
      contents: [
        'Evaluate strictly whether each candidate reference image is directly relevant to its study note section.',
        `Study note title: ${input.noteTitle}`,
        input.subject ? `Subject: ${input.subject}` : '',
        'Rules:',
        '- Approve ONLY when the Wikipedia page & image clearly depict the specific object, organism, structure, artifact, apparatus, landmark, or diagram needed for that section.',
        '- REJECT portraits of inventors/people when the section asks for an object or apparatus (e.g. reject Emil Erlenmeyer portrait for Erlenmeyer flask).',
        '- REJECT entertainment/TV/movie meanings, company logos, disambiguation pages, or loose analogies.',
        '',
        JSON.stringify(
          input.items.map((item) => ({
            sectionIndex: item.sectionIndex,
            sectionHeading: item.sectionHeading,
            sectionExcerpt: item.sectionSummaryText.slice(0, 220),
            requestedQuery: item.imageQuery,
            wikipediaTitle: item.candidate.title,
            wikipediaDescription: item.candidate.description,
            imageFileName: item.candidate.pageImageName,
          })),
          null,
          2
        ),
      ]
        .filter(Boolean)
        .join('\n'),
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            decisions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sectionIndex: { type: Type.INTEGER },
                  approved: { type: Type.BOOLEAN },
                },
                required: ['sectionIndex', 'approved'],
              },
            },
          },
          required: ['decisions'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '{}').trim()) as {
      decisions?: Array<{ sectionIndex?: number; approved?: boolean }>;
    };
    const approved = new Set<number>();
    for (const d of parsed.decisions ?? []) {
      if (typeof d.sectionIndex === 'number' && d.approved === true) {
        approved.add(d.sectionIndex);
      }
    }
    return approved;
  } catch {
    // If Gemini verification hits a transient error, fall back to deterministic candidate filtering
    return new Set(input.items.map((i) => i.sectionIndex));
  }
}

const IMAGE_FETCH_CONCURRENCY = 5;

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function normalizeImageQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export const resolveTopicImagesByTarget: ResolveTopicImagesByTargetFn = async (input) => {
  const resolved = new Map<string, ResolvedTopicImage>();
  const validRequests = input.requests.filter((r) => r.imageQuery.trim().length >= 2);
  if (validRequests.length === 0) {
    return resolved;
  }

  // Group requests by normalized query so identical terms only hit Wikipedia/Gemini once
  const queryGroups = new Map<
    string,
    {
      representative: TopicImageRequest;
      requests: TopicImageRequest[];
    }
  >();

  for (const req of validRequests) {
    const norm = normalizeImageQuery(req.imageQuery);
    const existing = queryGroups.get(norm);
    if (existing) {
      existing.requests.push(req);
    } else {
      queryGroups.set(norm, {
        representative: req,
        requests: [req],
      });
    }
  }

  const groupEntries = Array.from(queryGroups.entries());

  const fetched = await runWithConcurrency(
    groupEntries,
    IMAGE_FETCH_CONCURRENCY,
    async ([normQuery, group], queryIdx) => {
      try {
        const candidate = await fetchWikipediaCandidate(group.representative.imageQuery);
        return candidate ? { normQuery, queryIdx, group, candidate } : null;
      } catch {
        return null;
      }
    }
  );

  const nonNull = fetched.filter((item): item is NonNullable<typeof item> => item !== null);
  if (nonNull.length === 0) {
    return resolved;
  }

  const approvedQueryIndices =
    input.ai && input.model
      ? await approveCandidatesWithGemini({
          noteTitle: input.noteTitle,
          subject: input.subject,
          items: nonNull.map((entry) => ({
            sectionIndex: entry.queryIdx,
            sectionHeading: entry.group.representative.sectionHeading,
            sectionSummaryText: entry.group.representative.sectionSummaryText,
            imageQuery: entry.group.representative.imageQuery,
            candidate: entry.candidate,
          })),
          ai: input.ai,
          model: input.model,
        })
      : new Set(nonNull.map((entry) => entry.queryIdx));

  const approvedEntries = nonNull.filter((entry) => approvedQueryIndices.has(entry.queryIdx));
  if (approvedEntries.length === 0) {
    return resolved;
  }

  const reachabilityResults = await runWithConcurrency(
    approvedEntries,
    IMAGE_FETCH_CONCURRENCY,
    async (entry) => ({
      entry,
      reachable: await verifyImageReachable(entry.candidate.imageUrl),
    })
  );

  for (const { entry, reachable } of reachabilityResults) {
    if (!reachable) continue;
    for (const req of entry.group.requests) {
      const targetKey = req.targetKey ?? `section:${req.sectionIndex}`;
      if (resolved.has(targetKey)) continue;
      resolved.set(targetKey, {
        targetKey,
        sectionIndex: req.sectionIndex,
        src: entry.candidate.imageUrl,
        alt: entry.candidate.title,
        caption:
          req.imageCaption?.trim() ||
          `${entry.candidate.title}${entry.candidate.description ? ` — ${entry.candidate.description}` : ''}`,
      });
    }
  }

  return resolved;
};

export const resolveTopicImages: ResolveTopicImagesFn = async (input) => {
  const keyedRequests = input.requests.map((r) => ({
    ...r,
    targetKey: r.targetKey ?? `section:${r.sectionIndex}`,
  }));
  const byTarget = await resolveTopicImagesByTarget({
    ...input,
    requests: keyedRequests,
  });

  const bySection = new Map<number, ResolvedTopicImage>();
  for (const item of byTarget.values()) {
    if (!bySection.has(item.sectionIndex)) {
      bySection.set(item.sectionIndex, item);
    }
  }
  return bySection;
};
