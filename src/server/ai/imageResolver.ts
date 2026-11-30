import { ThinkingLevel, Type, type GoogleGenAI } from '@google/genai';
import { isAllowedNoteImageUrl } from '../../shared/tiptapSanitizer';

export const MAX_TOPIC_IMAGES_PER_NOTE = 3;

export interface TopicImageRequest {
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

export const resolveTopicImages: ResolveTopicImagesFn = async (input) => {
  const resolved = new Map<number, ResolvedTopicImage>();
  const boundedRequests = input.requests
    .filter((r) => r.imageQuery.trim().length >= 2)
    .slice(0, MAX_TOPIC_IMAGES_PER_NOTE);

  if (boundedRequests.length === 0) {
    return resolved;
  }

  const fetched = await Promise.all(
    boundedRequests.map(async (req) => {
      try {
        const candidate = await fetchWikipediaCandidate(req.imageQuery);
        return candidate ? { ...req, candidate } : null;
      } catch {
        return null;
      }
    })
  );

  const nonNull = fetched.filter((item): item is NonNullable<typeof item> => item !== null);
  if (nonNull.length === 0) {
    return resolved;
  }

  const approvedSet =
    input.ai && input.model
      ? await approveCandidatesWithGemini({
          noteTitle: input.noteTitle,
          subject: input.subject,
          items: nonNull,
          ai: input.ai,
          model: input.model,
        })
      : new Set(nonNull.map((item) => item.sectionIndex));

  const seenUrls = new Set<string>();
  const approvedItems = nonNull.filter((item) => approvedSet.has(item.sectionIndex));

  const reachabilityResults = await Promise.all(
    approvedItems.map(async (item) => ({
      item,
      reachable: await verifyImageReachable(item.candidate.imageUrl),
    }))
  );

  for (const { item, reachable } of reachabilityResults) {
    if (!reachable) continue;
    if (seenUrls.has(item.candidate.imageUrl)) continue;
    seenUrls.add(item.candidate.imageUrl);

    resolved.set(item.sectionIndex, {
      sectionIndex: item.sectionIndex,
      src: item.candidate.imageUrl,
      alt: item.candidate.title,
      caption: item.imageCaption?.trim() || `${item.candidate.title}${item.candidate.description ? ` — ${item.candidate.description}` : ''}`,
    });
  }

  return resolved;
};
