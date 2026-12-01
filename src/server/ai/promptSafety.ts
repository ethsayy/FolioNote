const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

const DELIMITER_TAG_RE =
  /<\s*\/?\s*(?:untrusted_[a-z0-9_]*|source_material|formatting_profile|custom_instructions|study_notes|note|reference_sample|system|system_instruction|instructions?|developer|assistant|user|prompt|context|tool_call|tool_response)\b(?:[^>]*>|$)/gi;

/**
 * Strips invisible control characters and Unicode bidirectional override
 * sequences that can obscure malicious instructions in prompts.
 */
export function stripUnsafeControlChars(text: string): string {
  if (typeof text !== 'string') return '';
  return text.replace(CONTROL_AND_BIDI_RE, ' ');
}

/**
 * Neutralizes XML-style prompt wrapper tags (including closing tags, opening
 * tags with spoofed attributes, or truncated trailing tags) inside untrusted
 * document or metadata strings so user/Canvas content cannot break out of
 * delimited data blocks.
 */
export function sanitizePromptDelimiterText(
  rawText: string | null | undefined,
  maxChars?: number
): string {
  if (typeof rawText !== 'string' || !rawText) return '';
  let cleaned = stripUnsafeControlChars(rawText)
    .replace(/\r\n/g, '\n')
    .replace(DELIMITER_TAG_RE, '[filtered-tag]');

  if (typeof maxChars === 'number' && maxChars >= 0 && cleaned.length > maxChars) {
    cleaned = cleaned.slice(0, maxChars).replace(DELIMITER_TAG_RE, '[filtered-tag]');
  }

  return cleaned.trim();
}

/**
 * Sanitizes short metadata values embedded inside prompt XML attributes
 * (such as note titles or uploaded filenames) by stripping quotes, angle
 * brackets, ampersands, newlines, and control characters.
 */
export function sanitizePromptAttr(
  rawValue: string | null | undefined,
  maxLen: number = 180
): string {
  if (typeof rawValue !== 'string' || !rawValue) return '';
  return stripUnsafeControlChars(rawValue)
    .replace(/["'<>`&\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
